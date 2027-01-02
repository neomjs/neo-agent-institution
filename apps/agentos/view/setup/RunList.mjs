import BaseList from '../../../../node_modules/neo.mjs/src/list/Base.mjs';
import SetupRun from '../../util/SetupRun.mjs';

/**
 * @summary What a press of Start does, step by step in plain words: the same list before the press and while it runs.
 *
 * It draws the Create door's {@link AgentOS.store.SetupSteps} and picks its rows with {@link AgentOS.util.SetupRun#getSteps},
 * so the order stays the recipe's. The recipe's own words, its status and its reason are under Details
 * ({@link AgentOS.view.setup.StepList}).
 * @class AgentOS.view.setup.RunList
 * @extends Neo.list.Base
 */
class RunList extends BaseList {
    /**
     * Two channels for where a step stands: the sign, and its word for a screen reader.
     * @member {Object} marks
     * @static
     */
    static marks = Object.freeze({
        asks   : Object.freeze({sign: '?', word: 'needs you'}),
        done   : Object.freeze({sign: '✓', word: 'done'}),
        failed : Object.freeze({sign: '✕', word: 'did not work'}),
        open   : Object.freeze({sign: '○', word: 'not done yet'}),
        running: Object.freeze({sign: '', word: 'running'})
    })

    static config = {
        /**
         * @member {String} className='AgentOS.view.setup.RunList'
         * @protected
         */
        className: 'AgentOS.view.setup.RunList',
        /**
         * @member {String} ntype='fm-setup-run-list'
         * @protected
         */
        ntype: 'fm-setup-run-list',
        /**
         * The Create door owns the Store.
         * @member {Boolean} autoDestroyStore=false
         */
        autoDestroyStore: false,
        /**
         * @member {String[]} baseCls=['fm-setup-run','neo-list']
         */
        baseCls: ['fm-setup-run', 'neo-list'],
        /**
         * The step the run stands at: `{id, mark}` with a key of {@link #marks}, or `null`.
         * @member {Object|null} current_=null
         * @reactive
         */
        current_: null,
        /**
         * @member {Boolean} disableSelection=true
         * @reactive
         */
        disableSelection: true
    }

    /**
     * @summary Draws the rows again with the new current step.
     * @param {Object|null} value
     * @param {Object|null} oldValue
     * @protected
     */
    afterSetCurrent(value, oldValue) {
        oldValue !== undefined && this.store && this.createItems()
    }

    /**
     * @summary One item per step a press covers, and none for the recipe's other rows.
     * @param {Object} record
     * @param {Number} index
     * @returns {Object|null}
     */
    createItem(record, index) {
        let me = this,
            item, mark;

        if (!SetupRun.getSteps(me.store.items).includes(record)) return null;

        item = super.createItem(record, index);
        mark = me.getMark(record);

        item.cls.push(`is-${mark}`);

        if (mark === 'running') {
            item['aria-current'] = 'step'
        }

        return item
    }

    /**
     * @summary The sign, the step's words, and the sign's word for a screen reader.
     * @param {Object} record
     * @returns {Object[]}
     */
    createItemContent(record) {
        let {sign, word} = RunList.marks[this.getMark(record)];

        return [
            {cls: ['fm-setup-run-sign'], 'aria-hidden': 'true', text: sign},
            {cls: ['fm-setup-run-words'], text: SetupRun.getWords(record)},
            {cls: ['fm-setup-run-state'], text: word}
        ]
    }

    /**
     * @summary Where one step stands.
     * @param {Object} record
     * @returns {String} A key of {@link #marks}
     * @protected
     */
    getMark({id, status}) {
        let {current} = this;

        return current?.id === id ? current.mark : status === 'ok' ? 'done' : 'open'
    }
}

export default Neo.setupClass(RunList);
