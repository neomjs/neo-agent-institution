import {readFile} from 'node:fs/promises';
import {join}     from 'node:path';

const
    repos   = Object.freeze({product: 'neo-agent-institution', brain: 'neo-agent-brain', engine: 'neo'}),
    roles   = Object.freeze(Object.keys(repos)),
    reasons = Object.freeze({
        'fetch-failed'      : 'the build could not fetch dev',
        'history-unreadable': 'Git history could not be read',
        'revision-unreadable': 'the installed revision was not available in Git',
        'shallow-history'   : 'the build had incomplete Git history',
        'unrelated-history' : 'the build and dev have no common ancestor',
        'upstream-unreadable': 'the build could not resolve dev'
    }),
    hash    = value => typeof value === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value) ? value : null,
    isoDate = value => {
        if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(value)) return null;
        const ms = Date.parse(value);
        return Number.isFinite(ms) ? new Date(ms).toISOString() : null
    },
    count   = value => Number.isSafeInteger(value) && value >= 0;

/**
 * Project only public build facts from the package receipt. Comparison is a
 * dated build-time observation, never a statement about present-day dev.
 * @param {Object} receipt
 * @returns {Object}
 */
export function projectInstalledBuild(receipt) {
    if (!receipt?.owners || typeof receipt.owners !== 'object' || Array.isArray(receipt.owners)) {
        return {state: 'receipt-unreadable'}
    }

    return {
        state: 'available',
        owners: Object.fromEntries(roles.map(role => {
            const owner    = receipt.owners[role],
                  revision = hash(owner?.revision),
                  witness  = role === 'brain' ? owner?.freshness : null,
                  checkedAt = isoDate(witness?.checkedAt),
                  upstream = hash(witness?.originDev),
                  bound    = revision && revision === witness?.revision;

            let comparison = {reason: revision ? 'no build-time comparison was recorded' : 'revision not recorded'};
            if (bound && witness.state === 'unverified' && Object.hasOwn(reasons, witness.reason)) {
                comparison = {reason: reasons[witness.reason]}
            } else if (bound && witness.state === 'verified') {
                const {aheadBy, behindBy} = witness;
                if (checkedAt && upstream && count(aheadBy) && count(behindBy) &&
                    ((upstream === revision) === (aheadBy === 0 && behindBy === 0))) {
                    comparison = {aheadBy, behindBy, checkedAt, upstream}
                } else {
                    comparison = {reason: 'the recorded comparison was incomplete'}
                }
            }

            return [role, {revision, committedAt: revision ? isoDate(owner?.committedAt) : null, comparison}]
        }))
    }
}

/**
 * Read the shell-owned package receipt with no renderer-provided file path.
 * @param {String|null} organismRoot
 * @returns {Promise<Object>}
 */
export async function readInstalledBuild(organismRoot) {
    if (!organismRoot) return {state: 'not-packaged'};

    try {
        return projectInstalledBuild(JSON.parse(await readFile(join(organismRoot, 'organism-build-info.json'), 'utf8')))
    } catch (error) {
        return {state: error.code === 'ENOENT' ? 'receipt-missing' : 'receipt-unreadable'}
    }
}

/**
 * Read only the public GitHub facts for an exact, receipt-owned revision. No renderer URL,
 * token, repository, or path is accepted; no remote error body leaves main.
 * @param {String} role
 * @param {Object} owner
 * @param {Object} [options]
 * @returns {Promise<Object>}
 */
async function refreshOwner(role, owner, {fetchImpl = globalThis.fetch, now = Date.now} = {}) {
    if (!owner.revision || !Object.hasOwn(repos, role)) return owner;

    const revision = owner.revision,
          base     = `https://api.github.com/repos/neomjs/${repos[role]}`,
          read     = async suffix => {
              try {
                  const result = await fetchImpl(`${base}/${suffix}`, {
                      headers : {Accept: 'application/vnd.github+json', 'User-Agent': 'Neo-Fleet-Manager'},
                      redirect: 'error',
                      signal  : AbortSignal.timeout(4000)
                  });
                  return result.ok ? await result.json() : null
              } catch {
                  return null
              }
          },
          checkedAt = new Date(now()).toISOString(),
          [comparison, commit] = await Promise.all([
              read(`compare/dev...${revision}`),
              owner.committedAt ? null : read(`commits/${revision}`)
          ]),
          upstream = hash(comparison?.base_commit?.sha),
          aheadBy  = comparison?.ahead_by,
          behindBy = comparison?.behind_by,
          valid    = upstream && count(aheadBy) && count(behindBy) &&
              ((upstream === revision) === (aheadBy === 0 && behindBy === 0)) &&
              comparison?.status === (behindBy ? (aheadBy ? 'diverged' : 'behind') : (aheadBy ? 'ahead' : 'identical')),
          committedAt = owner.committedAt ?? (commit?.sha === revision ? isoDate(commit?.commit?.committer?.date) : null);

    return {
        ...owner,
        committedAt,
        comparison: valid
            ? {aheadBy, behindBy, checkedAt, upstream, source: 'github'}
            : {...owner.comparison, refreshUnavailable: true}
    }
}

/**
 * The shell asks once per short window, including repeated System view creation in multiple
 * windows. Cache successes and failures together; the installed receipt is immutable for a
 * running packaged application. GitHub is public and the request never carries a credential.
 * @param {Object} [options]
 * @returns {Function}
 */
export function createInstalledBuildReader({fetchImpl = globalThis.fetch, now = Date.now, intervalMs = 120000} = {}) {
    let cached = null, expiresAt = 0, pending = null;

    return async function read(organismRoot) {
        if (cached && now() < expiresAt) return cached;
        if (pending) return pending;

        pending = (async () => {
            const result = await readInstalledBuild(organismRoot);
            if (result.state === 'available') {
                const owners = await Promise.all(roles.map(async role => [role, await refreshOwner(role, result.owners[role], {fetchImpl, now})]));
                result.owners = Object.fromEntries(owners)
            }
            cached = result;
            expiresAt = now() + intervalMs;
            return result
        })();
        try {
            return await pending
        } finally {
            pending = null
        }
    }
}
