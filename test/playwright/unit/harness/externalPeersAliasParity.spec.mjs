import {expect, test}          from '@playwright/test';
import {loadAgentOsModule}     from '../../fixtures.mjs';
import {normalizeExternalPeer} from '../../../../harness/externalPeers.mjs';

const {normalizeConceptKey} = await loadAgentOsModule('ai/services/graph/conceptSpineCanonicalization.mjs');

/**
 * Pins the alias grammar to the key the plane's mailbox gives every tag it stores and filters on
 * (neo-agent-brain `normalizeConceptKey`). An accepted alias is its own key, so no two declared peers read one
 * exchange record, and none reads them all. Cross-repository: runs with a bound Brain runtime root.
 */
test.describe('harness/externalPeers — the alias grammar against the plane\'s tag keys', () => {
    const
        tagKey   = alias => normalizeConceptKey(`external-peer:${alias}`),
        accepted = alias => normalizeExternalPeer({alias, channel: 'Forum'}).peer?.alias === alias;

    test('an accepted alias is its own key, so two accepted aliases never share an exchange tag', () => {
        ['ivy', 'ivy-j', 'a1-b2-c3', '7', 'x'.repeat(64)].forEach(alias => {
            expect(accepted(alias), alias).toBe(true);
            expect(tagKey(alias), alias).toBe(`external-peer-${alias}`)
        })
    });

    test('each spelling the plane folds into an accepted alias\'s key, and the alias that folds into the exchange tag, is refused', () => {
        [['Ivy', 'ivy'], ['IVY', 'ivy'], ['ivy_j', 'ivy-j'], ['ivy.j', 'ivy-j'], ['ivyJ', 'ivy-j'], ['ivy--j', 'ivy-j'], ['iVy', 'i-vy']].forEach(([variant, alias]) => {
            expect(tagKey(variant), `${variant} folds into ${alias}`).toBe(tagKey(alias));
            expect(accepted(variant), variant).toBe(false)
        });

        expect(tagKey('exchange')).toBe(normalizeConceptKey('external-peer-exchange'));
        expect(accepted('exchange')).toBe(false)
    });
});
