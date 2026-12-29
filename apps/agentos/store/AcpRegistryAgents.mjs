import AcpRegistryAgentModel from '../model/AcpRegistryAgent.mjs';
import Store                 from '../../../node_modules/neo.mjs/src/data/Store.mjs';

/**
 * Deterministic ordering of gallery tiers: already installed on this machine first,
 * then agents that can start without paying, then all remaining agents.
 * @type {Readonly<Record<String, Number>>}
 */
const GROUP_RANK = Object.freeze({
    installed: 0,
    free     : 1,
    other    : 2
});

/**
 * @summary Store of ACP registry agents driving the add-agent gallery.
 *
 * Uses Neo.mjs collection `sorters` and `filters` as the single source of truth for ordering and
 * filter-as-you-type search:
 * 1. Installed on this machine (`alreadyInstalled` / `group === 'installed'`)
 * 2. Free to start without paying (`group === 'free'` / `freeToStart && runnable`)
 * 3. All other agents (`group === 'other'`)
 * Within every group, agents sort case-insensitively by `name` with `id` as the tie-breaker.
 *
 * @class AgentOS.store.AcpRegistryAgents
 * @extends Neo.data.Store
 */
class AcpRegistryAgents extends Store {
    static GROUP_RANK = GROUP_RANK

    static config = {
        /**
         * @member {String} className='AgentOS.store.AcpRegistryAgents'
         * @protected
         */
        className: 'AgentOS.store.AcpRegistryAgents',
        /**
         * Filter-as-you-type predicate across name, id, maker, description, and authors.
         * @member {Object[]} filters
         * @reactive
         */
        filters: [{
            filterBy(data) {
                return AcpRegistryAgents.isFilteredOut(data)
            },
            property: 'query',
            value   : ''
        }],
        /**
         * @member {String} keyProperty='id'
         */
        keyProperty: 'id',
        /**
         * @member {Neo.data.Model} model=AcpRegistryAgentModel
         * @reactive
         */
        model: AcpRegistryAgentModel,
        /**
         * Deterministic three-tier ordering with alphabetical name sort within each tier.
         * @member {Object[]} sorters
         * @reactive
         */
        sorters: [{
            direction            : 'ASC',
            property             : 'group',
            reapplyOnRecordChange: true,
            sortBy(a, b) {
                return AcpRegistryAgents.compareRecords(a, b)
            }
        }]
    }

    /**
     * @summary Compares two gallery records by tier rank, then case-insensitive name, then id.
     * @param {Object} a First record
     * @param {Object} b Second record
     * @returns {Number} Negative, zero, or positive comparator result
     */
    static compareRecords(a, b) {
        let rankDiff = AcpRegistryAgents.groupRankOf(a) - AcpRegistryAgents.groupRankOf(b),
            nameA, nameB, nameDiff;

        if (rankDiff !== 0) {
            return rankDiff
        }

        nameA    = String(a?.name || a?.id || '');
        nameB    = String(b?.name || b?.id || '');
        nameDiff = nameA.localeCompare(nameB, 'en', {sensitivity: 'base'});

        return nameDiff !== 0 ? nameDiff : String(a?.id || '').localeCompare(String(b?.id || ''), 'en')
    }

    /**
     * @summary Derives the numeric sort tier for one record.
     * @param {Object} record Gallery record
     * @returns {Number} 0 for installed, 1 for free-to-start, 2 for others
     */
    static groupRankOf(record) {
        if (record?.alreadyInstalled) {
            return GROUP_RANK.installed
        }

        if (record?.group && Object.hasOwn(GROUP_RANK, record.group)) {
            return GROUP_RANK[record.group]
        }

        if (record?.freeToStart && record?.runnable !== false) {
            return GROUP_RANK.free
        }

        return GROUP_RANK.other
    }

    /**
     * @summary Collection filter predicate: returns true when `item` should be excluded for `value`.
     * @param {Object} data       Neo collection filter callback payload
     * @param {Object} data.item  Candidate record
     * @param {String} data.value Current search query
     * @returns {Boolean} True to filter the item out; false to keep it
     */
    static isFilteredOut({item, value}={}) {
        let needle = String(value ?? '').trim().toLowerCase(),
            authors, haystack;

        if (!needle) {
            return false
        }

        authors  = Array.isArray(item?.authors) ? item.authors.join(' ') : '';
        haystack = [item?.name, item?.id, item?.maker, item?.description, authors]
            .filter(Boolean)
            .join(' ')
            .toLowerCase();

        return !haystack.includes(needle)
    }

    /**
     * @summary Updates the active search filter value so the store and bound list filter live.
     * @param {String} [query=''] Operator-typed search text
     */
    setSearchQuery(query='') {
        let filter = this.getFilter('query');

        if (filter) {
            filter.value = String(query ?? '')
        } else {
            this.filters = [{
                filterBy(data) {
                    return AcpRegistryAgents.isFilteredOut(data)
                },
                property: 'query',
                value   : String(query ?? '')
            }]
        }
    }
}

export default Neo.setupClass(AcpRegistryAgents);
