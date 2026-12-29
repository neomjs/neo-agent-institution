import Model from '../../../node_modules/neo.mjs/src/data/Model.mjs';

/**
 * @summary One coding agent entry from the Fleet ACP registry gallery.
 *
 * Represents the public, sanitized catalog and pre-download inspection metadata for an Agent Client
 * Protocol (ACP) agent returned by `listAcpRegistryAgents`, `inspectAcpRegistryAgent`, and
 * `getAcpRegistryIcon`. Foreign icon URLs are never stored or rendered here — only Fleet-cleaned
 * `data:image/svg+xml` data URIs (`iconDataUri`) or the letter fallback.
 *
 * @class AgentOS.model.AcpRegistryAgent
 * @extends Neo.data.Model
 */
class AcpRegistryAgent extends Model {
    static config = {
        /**
         * @member {String} className='AgentOS.model.AcpRegistryAgent'
         * @protected
         */
        className: 'AgentOS.model.AcpRegistryAgent',
        /**
         * @member {String} keyProperty='id'
         * @reactive
         */
        keyProperty: 'id',
        /**
         * @member {Object[]} fields
         * @reactive
         */
        fields: [{
            name        : 'alreadyInstalled',
            type        : 'Boolean',
            defaultValue: false
        }, {
            name        : 'authors',
            type        : 'Array',
            defaultValue: []
        }, {
            name        : 'currentVersionInstalled',
            type        : 'Boolean',
            defaultValue: false
        }, {
            name        : 'description',
            type        : 'String',
            defaultValue: ''
        }, {
            name        : 'freeToStart',
            type        : 'Boolean',
            defaultValue: false
        }, {
            name        : 'group',
            type        : 'String',
            defaultValue: 'other'
        }, {
            name        : 'hasChecksum',
            type        : 'Boolean',
            defaultValue: false
        }, {
            name        : 'hasIcon',
            type        : 'Boolean',
            defaultValue: false
        }, {
            name        : 'iconDataUri',
            type        : 'String',
            defaultValue: null
        }, {
            name        : 'iconPath',
            type        : 'String',
            defaultValue: null
        }, {
            name: 'id',
            type: 'String'
        }, {
            name        : 'installedVersions',
            type        : 'Array',
            defaultValue: []
        }, {
            name        : 'license',
            type        : 'String',
            defaultValue: null
        }, {
            name        : 'licenseUrl',
            type        : 'String',
            defaultValue: null
        }, {
            name        : 'maker',
            type        : 'String',
            defaultValue: ''
        }, {
            name        : 'method',
            type        : 'String',
            defaultValue: null
        }, {
            name        : 'name',
            type        : 'String',
            defaultValue: ''
        }, {
            name        : 'packageName',
            type        : 'String',
            defaultValue: null
        }, {
            name        : 'reason',
            type        : 'String',
            defaultValue: null
        }, {
            name        : 'repository',
            type        : 'String',
            defaultValue: null
        }, {
            name        : 'runnable',
            type        : 'Boolean',
            defaultValue: true
        }, {
            name        : 'sha256',
            type        : 'String',
            defaultValue: null
        }, {
            name        : 'sizeBytes',
            type        : 'Integer',
            defaultValue: null
        }, {
            name        : 'sizeKnown',
            type        : 'Boolean',
            defaultValue: false
        }, {
            name        : 'source',
            type        : 'String',
            defaultValue: 'public'
        }, {
            name        : 'sourceUrl',
            type        : 'String',
            defaultValue: null
        }, {
            name        : 'target',
            type        : 'String',
            defaultValue: null
        }, {
            name        : 'version',
            type        : 'String',
            defaultValue: ''
        }, {
            name        : 'website',
            type        : 'String',
            defaultValue: null
        }]
    }
}

export default Neo.setupClass(AcpRegistryAgent);
