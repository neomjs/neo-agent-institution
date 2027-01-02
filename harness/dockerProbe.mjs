import path            from 'node:path';
import {pathToFileURL} from 'node:url';
import {isLocalPlane}  from './wakeReceiver.mjs';

/**
 * @module harness/dockerProbe
 * @summary Whether Docker is down, asked while a plane on this machine stays silent: a local Agent OS runs in Docker, and without it
 * the shell could only say that nobody answers.
 */

/**
 * How long Docker's command line may take. A hanging Docker is no Docker that says it's down.
 * @type {Number}
 */
export const DOCKER_PROBE_TIMEOUT_MS = 5_000;

/**
 * @summary Asks Docker the way the setup wizard does. The Brain's modules know where the command line lies and which of its words mean
 * "not running", so the shell keeps no second list of either.
 * @param {Object}   options
 * @param {String}   options.planeBase   A plane on another host has nothing to do with this machine's Docker.
 * @param {String}   options.runtimeRoot Absolute Brain checkout or packaged organism root.
 * @param {Function} [options.load]      `file => Promise<module>` seam for tests.
 * @returns {Promise<Boolean|null>} `false` when Docker says that it isn't running, `null` for every other answer: it runs, it isn't
 *     installed, it may not be asked, or nobody can say.
 */
export async function probeDocker({planeBase, runtimeRoot, load = file => import(pathToFileURL(path.join(runtimeRoot, file)).href)}) {
    if (!isLocalPlane(planeBase)) return null;

    const
        [{createHost}, {createDefaultReaders, describeUncertainty}] = await Promise.all([
            load('ai/services/fleet/hostEffects.mjs'),
            load('ai/services/fleet/probePlacement.mjs')
        ]),
        host = createHost(),
        run  = (file, args) => host.run(file, args, {timeout: DOCKER_PROBE_TIMEOUT_MS});

    try {
        await createDefaultReaders({run}).vmInfo();
        return null
    } catch (error) {
        return describeUncertainty('vmInfo', error.message).class === 'docker-stopped' ? false : null
    }
}
