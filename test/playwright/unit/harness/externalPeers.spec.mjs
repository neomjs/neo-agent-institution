import {expect, test}                         from '@playwright/test';
import {mkdtempSync, rmSync, writeFileSync}   from 'node:fs';
import {tmpdir}                               from 'node:os';
import path                                   from 'node:path';
import {EXTERNAL_PEERS_FILE, readExternalPeers} from '../../../../harness/externalPeers.mjs';

/**
 * A fresh `userData` stand-in holding `external-peers.json` with the given text, or no file at all.
 * @param {String|null} text
 * @returns {String} The directory.
 */
function userData(text) {
    const dir = mkdtempSync(path.join(tmpdir(), 'external-peers-'));

    text !== null && writeFileSync(path.join(dir, EXTERNAL_PEERS_FILE), text);

    return dir
}

test.describe('harness/externalPeers — the tenant\'s declared external peers', () => {
    const dirs = [];

    test.afterEach(() => {
        dirs.splice(0).forEach(dir => rmSync(dir, {force: true, recursive: true}))
    });

    test('a missing file declares no peer and refuses nothing', () => {
        const dir = userData(null);

        dirs.push(dir);

        expect(readExternalPeers({dir})).toEqual({peers: [], refusals: []})
    });

    test('a declared peer reads back with its link, and linkOpens follows the shell\'s external hand-off rule', () => {
        const dir = userData(JSON.stringify({peers: [
            {alias: 'ivy',  channel: 'Forum #agents', link: 'https://github.com/example/route'},
            {alias: 'iris', channel: 'Email',         link: 'https://example.org/route'},
            {alias: 'kai',  channel: 'Mailbox'}
        ]}));

        dirs.push(dir);

        expect(readExternalPeers({dir})).toEqual({
            peers: [
                {alias: 'ivy',  channel: 'Forum #agents', link: 'https://github.com/example/route', linkOpens: true},
                {alias: 'iris', channel: 'Email',         link: 'https://example.org/route',        linkOpens: false},
                {alias: 'kai',  channel: 'Mailbox',       link: null,                               linkOpens: false}
            ],
            refusals: []
        })
    });

    test('a file that does not parse, or has no peers array, declares none and says why', () => {
        const broken = userData('{"peers": ['), shapeless = userData(JSON.stringify([{alias: 'ivy', channel: 'Forum'}]));

        dirs.push(broken, shapeless);

        expect(readExternalPeers({dir: broken})).toEqual({peers: [], refusals: [`${EXTERNAL_PEERS_FILE} is not valid JSON`]});
        expect(readExternalPeers({dir: shapeless})).toEqual({peers: [], refusals: [`${EXTERNAL_PEERS_FILE} has no "peers" array`]})
    });

    test('an entry that breaks a rule, or repeats an alias, is left out with its reason while the others stand', () => {
        const dir = userData(JSON.stringify({peers: [
            {alias: 'ivy',           channel: 'Forum #agents'},
            {alias: 'external:peer', channel: 'Forum'},
            {alias: 'kai',           channel: ''},
            {alias: 'lee',           channel: 'Email', link: 'http://example.org/route'},
            {alias: 'max',           channel: 'Email', link: 'https://user:secret@example.org/route'},
            {alias: 'ivy',           channel: 'Mailbox'}
        ]}));

        dirs.push(dir);

        expect(readExternalPeers({dir})).toEqual({
            peers   : [{alias: 'ivy', channel: 'Forum #agents', link: null, linkOpens: false}],
            refusals: [
                `${EXTERNAL_PEERS_FILE} peers[1]: alias must be 1-64 lowercase letters or digits, in words joined by single dashes`,
                `${EXTERNAL_PEERS_FILE} peers[2]: channel must be text of 1-80 characters`,
                `${EXTERNAL_PEERS_FILE} peers[3]: link must be an https URL without credentials`,
                `${EXTERNAL_PEERS_FILE} peers[4]: link must be an https URL without credentials`,
                `${EXTERNAL_PEERS_FILE} peers[5]: alias "ivy" is declared twice`
            ]
        })
    });

    test('a spelling the plane would fold into another alias\'s tag, or into the exchange tag, is left out', () => {
        const variants = ['Ivy', 'IVY', 'iVy', 'ivy_j', 'ivy.j', 'ivyJ', 'ivy--j', '-ivy'],
              dir      = userData(JSON.stringify({peers: [
                  {alias: 'ivy', channel: 'Forum #agents'},
                  ...variants.map(alias => ({alias, channel: 'Forum'})),
                  {alias: 'exchange', channel: 'Forum'}
              ]}));

        dirs.push(dir);

        expect(readExternalPeers({dir})).toEqual({
            peers   : [{alias: 'ivy', channel: 'Forum #agents', link: null, linkOpens: false}],
            refusals: [
                ...variants.map((alias, index) => `${EXTERNAL_PEERS_FILE} peers[${index + 1}]: alias must be 1-64 lowercase letters or digits, in words joined by single dashes`),
                `${EXTERNAL_PEERS_FILE} peers[${variants.length + 1}]: alias "exchange" would read every exchange record`
            ]
        })
    });
});
