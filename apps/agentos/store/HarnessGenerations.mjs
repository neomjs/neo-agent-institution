import HarnessGenerationModel from '../model/HarnessGeneration.mjs';
import Store                  from '../../../node_modules/neo.mjs/src/data/Store.mjs';

/**
 * @class AgentOS.store.HarnessGenerations
 * @extends Neo.data.Store
 *
 * @summary Projection Store backing the Fleet cockpit's per-family Harness Generations list.
 * Populated from the `harnessGenerations` envelope published onto the cockpit's StateProvider.
 */
class HarnessGenerations extends Store {
    static config = {
        /**
         * @member {String} className='AgentOS.store.HarnessGenerations'
         * @protected
         */
        className: 'AgentOS.store.HarnessGenerations',
        /**
         * @member {String} keyProperty='family'
         */
        keyProperty: 'family',
        /**
         * @member {Neo.data.Model} model=HarnessGenerationModel
         * @reactive
         */
        model: HarnessGenerationModel,
        /**
         * @member {Object[]} data=[]
         */
        data: []
    }
}

export default Neo.setupClass(HarnessGenerations);
