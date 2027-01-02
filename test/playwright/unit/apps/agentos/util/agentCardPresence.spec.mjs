import {setup} from '../../../../setup.mjs';

setup({
    appConfig: {
        name: 'AgentCardPresenceTest'
    }
});

import {test, expect}    from '@playwright/test';
import Neo               from '../../../../../../node_modules/neo.mjs/src/Neo.mjs';
import * as core         from '../../../../../../node_modules/neo.mjs/src/core/_export.mjs';
import AgentCardPresence from '../../../../../../apps/agentos/util/AgentCardPresence.mjs';

/**
 * @summary Pure presence-band, turn-presence beacon, validation-staleness, and avatar-monogram
 * formatting for `AgentOS.view.fleet.roster.card.Container`.
 */
test.describe('AgentOS.util.AgentCardPresence', () => {
    test('exposes the closed presence, beacon, and monogram separator vocabularies', () => {
        expect(AgentCardPresence.BEACON_PRESENT_GLYPH).toBe('◉');
        expect(AgentCardPresence.PRESENCE_BAND_LABEL).toEqual({
            'active-turn' : 'active turn',
            fresh         : 'fresh',
            recent        : 'recent',
            dark          : 'dark',
            benched       : 'benched',
            neverConnected: 'never connected',
            online        : 'online',
            idle          : 'idle'
        });
        expect([...AgentCardPresence.ACTIVE_PRESENCE_BANDS]).toEqual([
            'active-turn', 'fresh', 'recent', 'online', 'idle'
        ]);
        expect(Object.keys(AgentCardPresence.BEACON_FACETS)).toEqual(['absent', 'stale']);
        expect(AgentCardPresence.BEACON_FACETS.absent.glyph).toBe('◌');
        expect(AgentCardPresence.BEACON_FACETS.stale.glyph).toBe('◎');
        expect(AgentCardPresence.nameSeparators).toBeInstanceOf(RegExp)
    });

    test('isObserved accepts only observed confidence with a state in the closed band vocabulary', () => {
        for (const state of Object.keys(AgentCardPresence.PRESENCE_BAND_LABEL)) {
            expect(AgentCardPresence.isObserved({confidence: 'observed', state}), state).toBe(true);
            expect(AgentCardPresence.isObserved({confidence: 'inferred', state}), `${state} inferred`).toBe(false);
            expect(AgentCardPresence.isObserved({confidence: 'none', state}), `${state} none`).toBe(false)
        }

        for (const invalid of [
            null,
            undefined,
            'fresh',
            {},
            {confidence: 'observed', state: 'unknown'},
            {confidence: 'observed', state: 'levitating'},
            {confidence: 'observed', state: 'toString'},
            {confidence: 'observed', state: '__proto__'}
        ]) {
            expect(AgentCardPresence.isObserved(invalid), String(invalid)).toBe(false)
        }
    });

    test('describe hides both band and beacon without residue for absent, degraded, or out-of-set observations', () => {
        for (const input of [
            null,
            undefined,
            {confidence: 'none', state: 'unknown', beacon: 'absent', validationState: 'stale-validated', since: '2026-08-09T10:55:00.000Z'},
            {confidence: 'observed', state: 'levitating', beacon: 'stale'}
        ]) {
            expect(AgentCardPresence.describe(input)).toEqual({
                band: {
                    ariaLabel: null,
                    cls      : ['fm-card-presence'],
                    hidden   : true,
                    text     : '',
                    title    : null
                },
                beacon: {
                    cls   : ['fm-card-beacon'],
                    hidden: true,
                    text  : '',
                    title : null
                }
            })
        }
    });

    test('describe renders observed graded and legacy raw presence bands with filled ring when nominal', () => {
        for (const [state, label] of Object.entries(AgentCardPresence.PRESENCE_BAND_LABEL)) {
            expect(AgentCardPresence.describe({confidence: 'observed', state}), state).toEqual({
                band: {
                    ariaLabel: null,
                    cls      : ['fm-card-presence'],
                    hidden   : false,
                    text     : `◉ ${label}`,
                    title    : null
                },
                beacon: {
                    cls   : ['fm-card-beacon'],
                    hidden: true,
                    text  : '',
                    title : null
                }
            })
        }
    });

    test('describeBeacon marks absent and stale beacons only on observed active bands', () => {
        for (const state of AgentCardPresence.ACTIVE_PRESENCE_BANDS) {
            const absent = AgentCardPresence.describe({confidence: 'observed', state, beacon: 'absent'}),
                  stale  = AgentCardPresence.describe({confidence: 'observed', state, beacon: 'stale'}),
                  label  = AgentCardPresence.PRESENCE_BAND_LABEL[state];

            expect(absent.band).toEqual({
                ariaLabel: `Presence: ${label}. No turn-presence beacon.`,
                cls      : ['fm-card-presence', 'fm-card-presence-beacon-absent'],
                hidden   : false,
                text     : `◌ ${label}`,
                title    : AgentCardPresence.BEACON_FACETS.absent.title
            });
            expect(absent.beacon).toEqual({
                cls   : ['fm-card-beacon', 'fm-card-beacon-absent'],
                hidden: false,
                text  : 'beacon absent',
                title : AgentCardPresence.BEACON_FACETS.absent.title
            });

            expect(stale.band).toEqual({
                ariaLabel: `Presence: ${label}. Turn-presence beacon stale.`,
                cls      : ['fm-card-presence', 'fm-card-presence-beacon-stale'],
                hidden   : false,
                text     : `◎ ${label}`,
                title    : AgentCardPresence.BEACON_FACETS.stale.title
            });
            expect(stale.beacon).toEqual({
                cls   : ['fm-card-beacon', 'fm-card-beacon-stale'],
                hidden: false,
                text  : 'beacon stale',
                title : AgentCardPresence.BEACON_FACETS.stale.title
            })
        }

        // Inactive bands ignore beacon facets; fresh/unobserved/unknown/prototype facets earn nothing
        for (const [state, beacon] of [
            ['dark', 'absent'],
            ['benched', 'stale'],
            ['neverConnected', 'absent'],
            ['active-turn', 'fresh'],
            ['fresh', 'unobserved'],
            ['fresh', undefined],
            ['fresh', 'glowing'],
            ['fresh', 'toString'],
            ['fresh', '__proto__']
        ]) {
            const projected = AgentCardPresence.describe({confidence: 'observed', state, beacon});

            expect(projected.beacon, `${state}/${beacon}`).toEqual({
                cls   : ['fm-card-beacon'],
                hidden: true,
                text  : '',
                title : null
            });
            expect(projected.band.text.startsWith('◉ '), `${state}/${beacon}`).toBe(true);
            expect(projected.band.cls, `${state}/${beacon}`).toEqual(['fm-card-presence']);
            expect(projected.band.ariaLabel, `${state}/${beacon}`).toBeNull();
            expect(projected.band.title, `${state}/${beacon}`).toBeNull()
        }
    });

    test('describe composes stale provider validation alone (with or without since) and alongside beacon facets', () => {
        const since     = Date.parse('2026-08-09T10:55:00.000Z'),
              withoutAt = AgentCardPresence.describe({
                  confidence     : 'observed',
                  state          : 'fresh',
                  validationState: 'stale-validated'
              }),
              withAt    = AgentCardPresence.describe({
                  confidence     : 'observed',
                  state          : 'fresh',
                  validationState: 'stale-validated',
                  since
              }),
              combined  = AgentCardPresence.describe({
                  confidence     : 'observed',
                  state          : 'recent',
                  beacon         : 'stale',
                  validationState: 'stale-validated',
                  since
              });

        expect(withoutAt.band).toEqual({
            ariaLabel: 'Presence: fresh. Provider validation stale.',
            cls      : ['fm-card-presence', 'fm-card-presence-stale'],
            hidden   : false,
            text     : '◉ fresh · validation stale',
            title    : null
        });

        expect(withAt.band).toEqual({
            ariaLabel: 'Presence: fresh. Provider validation stale.',
            cls      : ['fm-card-presence', 'fm-card-presence-stale'],
            hidden   : false,
            text     : '◉ fresh · validation stale',
            title    : `Provider validation stale since ${new Date(since).toISOString()}`
        });

        expect(combined.band).toEqual({
            ariaLabel: 'Presence: recent. Provider validation stale. Turn-presence beacon stale.',
            cls      : ['fm-card-presence', 'fm-card-presence-stale', 'fm-card-presence-beacon-stale'],
            hidden   : false,
            text     : '◎ recent · validation stale',
            title    : `Provider validation stale since ${new Date(since).toISOString()} ${AgentCardPresence.BEACON_FACETS.stale.title}`
        });
        expect(combined.beacon.hidden).toBe(false);
        expect(combined.beacon.text).toBe('beacon stale')
    });

    test('monogramFor derives upper-cased initials across spaces, hyphens, underscores, and dots', () => {
        expect(AgentCardPresence.monogramFor('Alexander Constantine Maximilianus')).toBe('AC');
        expect(AgentCardPresence.monogramFor('Eulalia Fontaine-Marchbanks')).toBe('EF');
        expect(AgentCardPresence.monogramFor('neo-opus-ada')).toBe('NO');
        expect(AgentCardPresence.monogramFor('neo_gemini_maryam')).toBe('NG');
        expect(AgentCardPresence.monogramFor('agent.zero')).toBe('AZ');
        expect(AgentCardPresence.monogramFor('  --_..alpha...beta__  ')).toBe('AB');
        expect(AgentCardPresence.monogramFor('Clio')).toBe('CL');
        expect(AgentCardPresence.monogramFor('X')).toBe('X');
        expect(AgentCardPresence.monogramFor('   ')).toBe('');
        expect(AgentCardPresence.monogramFor('---')).toBe('');
        expect(AgentCardPresence.monogramFor(null)).toBe('');
        expect(AgentCardPresence.monogramFor(undefined)).toBe('')
    })
});
