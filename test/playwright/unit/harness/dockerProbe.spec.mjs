import {expect, test} from '@playwright/test';
import {DOCKER_PROBE_TIMEOUT_MS, probeDocker} from '../../../../harness/dockerProbe.mjs';

// The Brain's modules are stand-ins: what they answer to Docker's real words is their own spec's business.

/**
 * @summary The two Brain modules, with a Docker that answers or fails with the given words.
 * @param {String|null} failure What the command line says, or `null` for an answer.
 * @returns {{asked: Object[], load: Function}}
 */
function brainWith(failure) {
    const
        asked   = [],
        modules = {
            'ai/services/fleet/hostEffects.mjs': {
                createHost: () => ({run: async (file, args, options) => {
                    asked.push({args, file, options});

                    if (failure) throw new Error(failure);

                    return {stdout: '34359738368 8 Ubuntu'}
                }})
            },
            'ai/services/fleet/probePlacement.mjs': {
                createDefaultReaders: ({run}) => ({vmInfo: () => run('docker', ['info'])}),
                describeUncertainty : (reader, reason) => ({class: reader === 'vmInfo' && reason.includes('is not up') ? 'docker-stopped' : 'unreadable'})
            }
        };

    return {asked, load: async file => modules[file]}
}

test.describe('probeDocker: whether a silent local plane is silent because Docker is down (#1296)', () => {
    const local = {planeBase: 'http://127.0.0.1:3102', runtimeRoot: '/brain'};

    test('only the Brain\'s "docker-stopped" reads as down; a running Docker and any other failure say nothing', async () => {
        expect(await probeDocker({...local, load: brainWith('the engine is not up').load})).toBe(false);
        expect(await probeDocker({...local, load: brainWith(null).load})).toBeNull();
        expect(await probeDocker({...local, load: brainWith('permission denied').load})).toBeNull();
        expect(await probeDocker({...local, load: brainWith('spawn docker ENOENT').load})).toBeNull()
    });

    test('it asks once, with a time limit, through the setup\'s own runner', async () => {
        const {asked, load} = brainWith(null);

        await probeDocker({...local, load});

        expect(asked).toEqual([{args: ['info'], file: 'docker', options: {timeout: DOCKER_PROBE_TIMEOUT_MS}}])
    });

    test('a plane on another host never asks, and neither does one without a readable address', async () => {
        for (const planeBase of ['https://plane.example.com', 'http://192.168.1.20:3102', 'nonsense', undefined]) {
            const {asked, load} = brainWith('the engine is not up');

            expect(await probeDocker({load, planeBase, runtimeRoot: '/brain'})).toBeNull();
            expect(asked).toEqual([])
        }
    })
});
