import {test, expect}     from '@playwright/test';
import fs                 from 'node:fs';
import path               from 'node:path';
import {fileURLToPath}    from 'node:url';
import {load as loadYaml} from 'js-yaml';

const
    repoRoot         = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..'),
    contributingPath = path.join(repoRoot, 'CONTRIBUTING.md'),
    workflowPath     = path.join(repoRoot, '.github/workflows/claim-responder.yml');

/**
 * @summary Loads and parses `.github/workflows/claim-responder.yml` alongside its raw YAML source.
 * @returns {{doc: Object, raw: String}}
 */
function readCallerWorkflow() {
    const raw = fs.readFileSync(workflowPath, 'utf8');
    return {doc: loadYaml(raw), raw}
}

/**
 * Pins the thin caller contract: issue, pull request and scheduled events, exact called-workflow token scopes,
 * pre-runner filters (curated labels, reporter self-comments, explicit uncurated slash claims, and
 * pull-request target gating), single-owner concurrency delegation to the called Engine job, a full
 * 40-hex commit SHA ref with zero local checkout, and aligned 24-hour contributor guidance.
 */
test.describe('claim-responder workflow caller contract', () => {
    test('routes author returns and scheduled checks with only the required permissions', () => {
        const {doc} = readCallerWorkflow();

        expect(doc.name).toBe('Claim responder');
        expect(Object.keys(doc.on).sort()).toEqual(['issue_comment', 'pull_request_target', 'schedule']);
        expect(doc.on.schedule).toEqual([{cron: '17 */6 * * *'}]);
        expect(doc.on.issue_comment).toEqual({types: ['created']});
        expect(doc.on.pull_request_target).toEqual({types: ['opened', 'reopened', 'edited', 'closed']});
        expect(doc.permissions).toEqual({
            actions        : 'write',
            checks         : 'read',
            contents       : 'read',
            issues         : 'write',
            'pull-requests': 'write',
            statuses       : 'read'
        });

        const
            condition = String(doc.jobs?.respond?.if ?? ''),
            arms      = condition.replace(/\s+/g, ' ').split(' || ( ').map(arm => arm.replace(/ \)$/, ''));

        // A PR author can return after closure. Only issue claims need the open-state check.
        expect(arms).toContain("github.event_name == 'schedule'");
        expect(arms).toContain([
            "github.event_name == 'issue_comment'",
            'github.event.issue.pull_request',
            "github.event.comment.user.type == 'User'",
            'github.event.comment.user.id == github.event.issue.user.id',
            "contains(github.event.comment.body, '/claim')"
        ].join(' && '));
        expect(condition).toContain('!github.event.issue.pull_request');
        expect(condition).toContain("github.event.issue.state == 'open'");
        expect(condition).toContain("github.event.comment.user.type != 'Bot'");
        expect(condition).toContain('["COLLABORATOR","MEMBER","OWNER"]');
        const labels = Array.from(condition.matchAll(/contains\(github\.event\.issue\.labels\.\*\.name, '([^']+)'\)/g), match => match[1]);
        expect(labels.sort()).toEqual(['good first issue', 'help appreciated', 'help wanted']);
        expect(condition).toContain('github.event.comment.user.id == github.event.issue.user.id');
        expect(condition).toContain('github.event.comment.user.login == github.event.issue.user.login');
        expect(condition).toContain("contains(github.event.comment.body, '/claim')");
        expect(condition).toContain("contains(github.event.comment.body, '/assign')");
        expect(condition).toContain("contains(github.event.comment.body, '/take')");
        expect(condition).toContain("github.event_name == 'pull_request_target'");
        expect(condition).toContain("github.event.pull_request.user.type != 'Bot'");
        expect(condition).toContain("github.event.action == 'closed'");
        expect(condition).toContain('github.event.pull_request.author_association');
    });

    test('new pushes use the same pinned Engine evaluator without a local queue or manual inputs', () => {
        const
            {doc: claim} = readCallerWorkflow(),
            pin          = claim.jobs.respond.uses.split('@')[1],
            doc          = loadYaml(fs.readFileSync(path.join(repoRoot, '.github/workflows/release-held-runs.yml'), 'utf8'));

        const merge = loadYaml(fs.readFileSync(path.join(repoRoot, '.github/workflows/merge-comment.yml'), 'utf8'));
        expect(merge.jobs.comment.uses).toBe(`neomjs/neo/.github/workflows/merge-comment.yml@${pin}`);

        expect(doc.on).toEqual({pull_request_target: {types: ['opened', 'reopened', 'synchronize']}});
        expect(doc.permissions).toEqual({
            actions        : 'write',
            contents       : 'read',
            issues         : 'read',
            'pull-requests': 'read'
        });
        expect(doc.concurrency).toBeUndefined();
        expect(doc.jobs).toEqual({
            release: {
                if  : `github.event.pull_request.user.type != 'Bot' && !contains(fromJSON('["COLLABORATOR","MEMBER","OWNER"]'), github.event.pull_request.author_association)`,
                uses: `neomjs/neo/.github/workflows/release-held-runs.yml@${pin}`
            }
        })
    });

    test('delegates via full 40-hex Engine SHA with zero local concurrency group, inputs, or steps', () => {
        const
            {doc, raw} = readCallerWorkflow(),
            jobEntries = Object.entries(doc.jobs ?? {});

        expect(doc.concurrency).toBeUndefined();
        expect(jobEntries).toHaveLength(1);
        expect(jobEntries[0][0]).toBe('respond');

        const respond = jobEntries[0][1];
        expect(respond.concurrency).toBeUndefined();
        expect(respond.uses).toMatch(/^neomjs\/neo\/\.github\/workflows\/claim-responder\.yml@[0-9a-f]{40}$/);
        expect(respond.with).toBeUndefined();
        expect(respond.secrets).toBeUndefined();
        expect(respond.steps).toBeUndefined();
        expect(respond['runs-on']).toBeUndefined();
        expect(raw).not.toContain('actions/checkout');
        expect(raw).not.toContain('pull_request.head');
    });

    test('a held pull request needs an accepted issue claim and an explicit return', () => {
        const guide = fs.readFileSync(contributingPath, 'utf8').replace(/\s+/g, ' ');

        expect(guide).toMatch(/comment `\/claim` on the issue.*?wait for the bot to accept/i);
        expect(guide).toMatch(/held.*?reserves nothing.*?time alone/i);
        expect(guide).toMatch(/claim the issue.*?once the bot accepts.*?`\/claim` on the same pull request/i);
        expect(guide).not.toMatch(/pull request can claim a free ticket|assigns the author of a qualifying pull request/i)
    });

    test('CONTRIBUTING.md states the canonical 24-hour claim contract with zero stale 3-day or race rhetoric', () => {
        const guide = fs.readFileSync(contributingPath, 'utf8');

        expect(guide).toContain('**24-hour claim window and protected delivery.**');
        expect(guide).toContain('first valid eligible claim comment');
        expect(guide).toContain('2026-12-26T10:00:00Z');
        expect(guide).toContain('CHANGES_REQUESTED');
        expect(guide).toContain('substantive file-changing');
        expect(guide).toContain('oldest eligible PR');
        expect(guide).toContain('https://github.com/neomjs/neo/blob/dev/CONTRIBUTING.md');
        expect(guide).not.toMatch(/a claim lasts 3 days/i);
        expect(guide).not.toMatch(/any comment you leave on the ticket starts the 3 days again/i);
        expect(guide).not.toMatch(/merge the first\s+approve-worthy PR/i);
    });
});
