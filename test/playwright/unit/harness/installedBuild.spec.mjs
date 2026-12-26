import {expect, test}            from '@playwright/test';
import {execFileSync}            from 'node:child_process';
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir}                  from 'node:os';
import {join}                    from 'node:path';
import {createInstalledBuildReader, projectInstalledBuild, readInstalledBuild} from '../../../../harness/installedBuild.mjs';
import {assessBrainFreshness, readCommitDate}       from '../../../../harness/pack.mjs';

const
    brain = 'a'.repeat(40),
    dev   = 'b'.repeat(40),
    at    = '2026-12-17T17:25:00.000Z';

test('installed build exposes exactly three owner facts and binds a dated comparison to the revision', () => {
    const result = projectInstalledBuild({
        path: '/private/build',
        owners: {
            product: {revision: 'c'.repeat(40), path: '/private/product'},
            brain  : {revision: brain, committedAt: at, freshness: {revision: brain, originDev: dev, checkedAt: at, state: 'verified', aheadBy: 0, behindBy: 4, newestMissing: 'not public'}},
            engine : {revision: 'dev'},
            other  : {revision: 'd'.repeat(40)}
        }
    });
    expect(result).toEqual({state: 'available', owners: {
        product: {revision: 'c'.repeat(40), committedAt: null, comparison: {reason: 'no build-time comparison was recorded'}},
        brain  : {revision: brain, committedAt: at, comparison: {aheadBy: 0, behindBy: 4, checkedAt: at, upstream: dev}},
        engine : {revision: null, committedAt: null, comparison: {reason: 'revision not recorded'}}
    }})
});

test('missing, malformed and checkout receipts never assert installed revisions', async () => {
    const root = await mkdtemp(join(tmpdir(), 'fm-build-'));
    try {
        await expect(readInstalledBuild(null)).resolves.toEqual({state: 'not-packaged'});
        await expect(readInstalledBuild(root)).resolves.toEqual({state: 'receipt-missing'});
        await writeFile(join(root, 'organism-build-info.json'), '{');
        await expect(readInstalledBuild(root)).resolves.toEqual({state: 'receipt-unreadable'})
    } finally {
        await rm(root, {force: true, recursive: true})
    }
});

test('only an exact matching upstream witness may report zero', () => {
    const read = freshness => projectInstalledBuild({owners: {brain: {revision: brain, freshness}}}).owners.brain.comparison;
    const witness = {revision: brain, originDev: brain, checkedAt: at, state: 'verified', aheadBy: 0, behindBy: 0};
    expect(read(witness)).toEqual({aheadBy: 0, behindBy: 0, checkedAt: at, upstream: brain});
    expect(read({...witness, originDev: dev})).not.toHaveProperty('behindBy');
    expect(read({...witness, revision: dev})).not.toHaveProperty('behindBy');
    expect(read({...witness, state: 'unverified', reason: 'shallow-history'})).toEqual({reason: 'the build had incomplete Git history'})
});

test('real Git history distinguishes exact current and behind; enclosing checkout cannot supply Engine date', async () => {
    const root = await mkdtemp(join(tmpdir(), 'fm-history-')),
          repo = join(root, 'repo'),
          clone = join(root, 'clone'),
          git = (cwd, ...args) => execFileSync('git', args, {cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']}).trim();
    try {
        git(root, 'init', '-b', 'dev', repo);
        git(repo, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com', 'commit', '--allow-empty', '-m', 'old');
        git(root, 'clone', repo, clone);
        const installed = git(clone, 'rev-parse', 'HEAD'),
              check = () => assessBrainFreshness({brainRoot: clone, revision: installed, allowStaleBrain: true});
        expect(check()).toMatchObject({state: 'verified', relation: 'equal', behindBy: 0});
        git(repo, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com', 'commit', '--allow-empty', '-m', 'new');
        expect(check()).toMatchObject({state: 'verified', relation: 'behind', behindBy: 1});
        expect(readCommitDate(clone, installed)).toBe(git(clone, 'show', '-s', '--format=%cI', installed));
        const archive = join(clone, 'mock-engine-archive');
        await mkdir(archive);
        expect(readCommitDate(archive, installed)).toBeNull()
    } finally {
        await rm(root, {force: true, recursive: true})
    }
});


test('current public comparison is bound to the exact receipt owner, with no credential or renderer URL', async () => {
    const root = await mkdtemp(join(tmpdir(), 'fm-compare-')),
          product = 'c'.repeat(40), engine = 'd'.repeat(40), calls = [];
    try {
        await writeFile(join(root, 'organism-build-info.json'), JSON.stringify({owners: {
            product: {revision: product, name: 'evil.example'}, brain: {revision: brain, committedAt: at}, engine: {revision: engine}
        }}));
        let clock = Date.parse(at);
        const reader = createInstalledBuildReader({now: () => clock, fetchImpl: async (url, options) => {
            calls.push({url, options});
            const parsed = new URL(url), revision = parsed.pathname.split('/').at(-1).split('...').at(-1);
            return {ok: true, json: async () => parsed.pathname.includes('/compare/')
                ? {base_commit: {sha: dev}, status: 'behind', ahead_by: 0, behind_by: 5}
                : {sha: revision, commit: {committer: {date: at}}}};
        }});
        const [result, second] = await Promise.all([reader(root), reader(root)]);
        expect(second).toEqual(result);
        expect(calls).toHaveLength(5);
        expect(calls.map(call => call.url).sort()).toEqual([
            `https://api.github.com/repos/neomjs/neo-agent-institution/compare/dev...${product}`,
            `https://api.github.com/repos/neomjs/neo-agent-institution/commits/${product}`,
            `https://api.github.com/repos/neomjs/neo-agent-brain/compare/dev...${brain}`,
            `https://api.github.com/repos/neomjs/neo/compare/dev...${engine}`,
            `https://api.github.com/repos/neomjs/neo/commits/${engine}`
        ].sort());
        for (const {options} of calls) {
            expect(options.headers).not.toHaveProperty('Authorization');
            expect(options.redirect).toBe('error')
        }
        expect(result.owners.engine).toEqual({revision: engine, committedAt: at,
            comparison: {aheadBy: 0, behindBy: 5, checkedAt: at, upstream: dev, source: 'github'}});
        await reader(root);
        expect(calls).toHaveLength(5);
        clock += 120001;
        await reader(root);
        expect(calls).toHaveLength(10)
    } finally {
        await rm(root, {force: true, recursive: true})
    }
});

test('unavailable or contradictory GitHub responses retain only a dated local witness', async () => {
    const root = await mkdtemp(join(tmpdir(), 'fm-compare-fail-'));
    try {
        await writeFile(join(root, 'organism-build-info.json'), JSON.stringify({owners: {
            brain: {revision: brain, freshness: {revision: brain, originDev: dev, checkedAt: at, state: 'verified', aheadBy: 0, behindBy: 4}},
            engine: {revision: 'd'.repeat(40)}
        }}));
        const reader = createInstalledBuildReader({fetchImpl: async url => {
            if (url.includes('/commits/')) return {ok: true, json: async () => ({sha: dev, commit: {committer: {date: at}}})};
            if (url.includes('neo-agent-brain')) return {ok: false};
            return {ok: true, json: async () => ({base_commit: {sha: dev}, status: 'identical', ahead_by: 0, behind_by: 0})}
        }});
        const {owners} = await reader(root);
        expect(owners.brain.comparison).toEqual({aheadBy: 0, behindBy: 4, checkedAt: at, upstream: dev, refreshUnavailable: true});
        expect(owners.engine.comparison).not.toHaveProperty('behindBy');
        expect(owners.engine.committedAt).toBeNull();
        expect(owners.product.comparison).toEqual({reason: 'revision not recorded'})
    } finally {
        await rm(root, {force: true, recursive: true})
    }
});
