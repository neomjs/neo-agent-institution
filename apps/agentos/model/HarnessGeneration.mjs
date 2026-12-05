import Model from '../../../node_modules/neo.mjs/src/data/Model.mjs';

/**
 * @class AgentOS.model.HarnessGeneration
 * @extends Neo.data.Model
 *
 * @summary One managed harness family row projected from the Fleet roster DTO's `harnessGenerations`
 * array. Literal strings use the `Html` field type so characters like `/`, `<`, or `:` survive
 * unescaped into VDOM text nodes.
 */
class HarnessGeneration extends Model {
    static config = {
        /**
         * @member {String} className='AgentOS.model.HarnessGeneration'
         * @protected
         */
        className: 'AgentOS.model.HarnessGeneration',
        /**
         * @member {String} keyProperty='family'
         * @reactive
         */
        keyProperty: 'family',
        /**
         * @member {Object[]} fields
         */
        fields: [{
            name: 'family',
            type: 'String'
        }, {
            name        : 'label',
            type        : 'Html',
            defaultValue: null
        }, {
            name        : 'optedIn',
            type        : 'Boolean',
            defaultValue: false
        }, {
            name        : 'optInReason',
            type        : 'Html',
            defaultValue: null
        }, {
            name        : 'state',
            type        : 'String',
            defaultValue: 'unknown'
        }, {
            name        : 'outcome',
            type        : 'String',
            defaultValue: null
        }, {
            name        : 'badge',
            type        : 'Html',
            defaultValue: null
        }, {
            name        : 'tone',
            type        : 'String',
            defaultValue: 'quiet'
        }, {
            name        : 'attention',
            type        : 'Boolean',
            defaultValue: false
        }, {
            name        : 'selectedVersion',
            type        : 'Html',
            defaultValue: null
        }, {
            name        : 'candidateVersion',
            type        : 'Html',
            defaultValue: null
        }, {
            name        : 'lastCheckAt',
            type        : 'String',
            defaultValue: null
        }, {
            name        : 'reason',
            type        : 'Html',
            defaultValue: null
        }, {
            name        : 'ledgerError',
            type        : 'Html',
            defaultValue: null
        }, {
            name        : 'statusReason',
            type        : 'Html',
            defaultValue: null
        }, {
            name        : 'selected',
            defaultValue: null
        }, {
            name        : 'recentRejections',
            defaultValue: null
        }]
    }
}

export default Neo.setupClass(HarnessGeneration);
