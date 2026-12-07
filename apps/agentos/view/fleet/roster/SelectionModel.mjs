import ListModel from '../../../../../node_modules/neo.mjs/src/selection/ListModel.mjs';

/**
 * The roster's selection semantics: single-select (one detail pane, one memories target — the
 * product contract), with the lifecycle-control carve-out — a click that lands inside a card's
 * control cluster (start/stop/restart) operates the agent and MUST NOT re-target the cockpit's
 * selection-driven panes, so those clicks never reach the base selection path. Keyboard: all four
 * arrows move item focus across the grid — Left/Right through the list's Navigator subscription
 * (the row-major flat order), Up/Down through this model's row hooks (±columns, live plugin
 * truth) — and Enter selects the focused row.
 *
 * @class AgentOS.view.fleet.roster.SelectionModel
 * @extends Neo.selection.ListModel
 */
class SelectionModel extends ListModel {
    static config = {
        /**
         * @member {String} className='AgentOS.view.fleet.roster.SelectionModel'
         * @protected
         */
        className: 'AgentOS.view.fleet.roster.SelectionModel',
        /**
         * @member {String} ntype='fm-roster-selection-model'
         * @protected
         */
        ntype: 'fm-roster-selection-model',
        /**
         * One selected resident at a time — multi-select has no product meaning here (one detail
         * inspector, one memories target).
         * @member {Boolean} singleSelect=true
         */
        singleSelect: true
    }

    /**
     * @summary The control-cluster carve-out: TRUE when a pointer path reaches a card's lifecycle
     * control cluster BEFORE the list item, i.e. the press landed inside the controls. Such a press
     * belongs to the lifecycle seam (`lifecycleIntent`) and selects nothing. The cockpit reads the same
     * rule to tell a selecting press from any other ({@link AgentOS.view.fleet.cockpit.Container#onCockpitMouseDown}).
     * @param {Object[]} [path=[]] The DOM path, innermost first.
     * @returns {Boolean}
     */
    insideLifecycleControls(path=[]) {
        const
            {itemCls}    = this.view,
            controlIndex = path.findIndex(node => node.cls?.includes('fm-card-control-verbs') || node.cls?.includes('fm-card-hook-approve')),
            itemIndex    = path.findIndex(node => node.cls?.includes(itemCls));

        return controlIndex > -1 && (itemIndex === -1 || controlIndex < itemIndex)
    }

    /**
     * @summary A click inside a card's lifecycle controls operates the agent and leaves the selection
     * untouched ({@link #insideLifecycleControls}); every other item click selects through the base path.
     * @param {Object} data The delegated list click; `data.path` is the DOM path, innermost first.
     */
    onListClick(data) {
        this.insideLifecycleControls(data.path) || super.onListClick(data)
    }

    /**
     * @summary Enter selects the row the Navigator's item focus sits on (`view.focusIndex` is kept
     * current by the base `onListNavigate`). A no-op without a focused row — and a no-op when the
     * key lands inside a card's lifecycle control cluster: Tab reaches the native control Buttons
     * from the list item, and Enter there is the verb's own activation (the same carve-out
     * {@link #onListClick} applies to a pointer), never a selection of the card that hosts it.
     * @param {Object} data The key event; `data.path` is the DOM path, innermost first.
     */
    onKeyDownEnter(data) {
        if ((data.path || []).some(node => node.cls?.includes('fm-card-control-verbs') || node.cls?.includes('fm-card-hook-approve'))) {
            return
        }

        const {focusIndex} = this.view;

        Neo.isNumber(focusIndex) && focusIndex > -1 && this.selectAt(focusIndex)
    }

    /**
     * @summary Escape clears the active roster selection so the selection-driven detail pane
     * returns to auto-hidden when unpinned. A key event inside a card's lifecycle control cluster
     * leaves the selection untouched.
     * @param {Object} data The key event; `data.path` is the DOM path, innermost first.
     */
    onKeyDownEscape(data) {
        if ((data?.path || []).some(node => node.cls?.includes('fm-card-control-verbs'))) {
            return
        }

        this.hasSelection() && this.deselectAll()
    }

    /**
     * @summary Deselects an item and, when an active selection is cleared non-silently, emits the
     * view's empty `select` envelope (`{records: [], selection}`) so the roster controller and
     * cockpit reconcile the cleared selection through the same seam as `select`.
     * @param {Object|Number|String} item
     * @param {Boolean} [silent]
     * @param {Object[]|String[]} [itemCollection=this.items]
     * @param {String} [selectedCls]
     */
    deselect(item, silent, itemCollection=this.items, selectedCls) {
        const had = itemCollection === this.items && this.isSelected(this.getSelectionItemId(item));

        super.deselect(item, silent, itemCollection, selectedCls);

        if (!silent && had && !this.hasSelection()) {
            this.view.fire('select', {records: [], selection: this.items})
        }
    }

    /**
     * @summary Clears all selected items and, when non-silent and previously non-empty, emits the
     * view's empty `select` envelope (`{records: [], selection}`).
     * @param {Boolean} [silent]
     * @param {Object[]|String[]} [itemCollection=this.items]
     */
    deselectAll(silent, itemCollection=this.items) {
        const had = itemCollection === this.items && itemCollection.length > 0;

        super.deselectAll(silent, itemCollection);

        if (!silent && had && !this.hasSelection()) {
            this.view.fire('select', {records: [], selection: this.items})
        }
    }

    /**
     * @summary ArrowDown moves item focus one visual ROW down (+columns in the row-major flat
     * order) — the grid's vertical axis, complementing the Navigator's horizontal pair.
     * @param {Object} data The key event.
     */
    onKeyDownDown(data) {
        this.navigateRow(1)
    }

    /**
     * @summary ArrowUp moves item focus one visual ROW up (−columns).
     * @param {Object} data The key event.
     */
    onKeyDownUp(data) {
        this.navigateRow(-1)
    }

    /**
     * @summary Move item focus by whole visual rows, through the ONE focus authority.
     *
     * The column count is live plugin truth — {@link Neo.list.plugin.Animate} re-derives it from
     * the list's own measured width on every resize — so vertical steps stay visually true through
     * every reflow; without the plugin (or at one column) the step degrades to the flat order.
     * Vertical edges are hard stops: a step that would leave the grid is a no-op, never a wrap and
     * never a column jump (the Navigator's own horizontal pair owns wrap semantics).
     *
     * The move DELEGATES to the list's own {@link Neo.list.Base#updateItemFocus}, which owns the
     * complete Navigator envelope: the top-level `windowId` the remote layer routes multi-window
     * calls by (a nested-only id would silently route a popped-out roster's focus to the main
     * window), the enriched subscription data block, headerless index translation, and the
     * not-yet-mounted replay.
     * @param {Number} step ±1 visual row.
     * @protected
     */
    navigateRow(step) {
        const
            {view}  = this,
            columns = view.getPlugin('plugin-list-animate')?.columns || 1,
            count   = view.store?.getCount() ?? 0,
            current = Neo.isNumber(view.focusIndex) ? view.focusIndex : -1,
            target  = current === -1 ? 0 : current + step * columns;

        if (count < 1 || (current !== -1 && (target < 0 || target >= count))) {
            return
        }

        view.updateItemFocus(target)
    }
}

export default Neo.setupClass(SelectionModel);
