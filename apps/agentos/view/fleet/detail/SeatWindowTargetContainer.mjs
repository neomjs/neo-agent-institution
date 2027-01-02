import Button           from '../../../../../node_modules/neo.mjs/src/button/Base.mjs';
import Container        from '../../../../../node_modules/neo.mjs/src/container/Base.mjs';
import SeatWindowTarget from '../../../util/SeatWindowTarget.mjs';
import SourceHealth     from '../../../util/SourceHealth.mjs';

const pendingLabels = Object.freeze({adopt: 'Saving current window place…', apply: 'Moving seat window back…', forget: 'Forgetting saved place…'});

/**
 * @class AgentOS.view.fleet.detail.SeatWindowTargetContainer
 * @extends Neo.container.Base
 * @summary Agent Detail › Status's window-place section for managed desktop-harness seats: shows
 * the saved monitor-anchored place (or plain-word missing-monitor / refusal reason) and exposes
 * Keep this place, Put window back, and Forget place with zero coordinate inputs.
 */
class SeatWindowTargetContainer extends Container {
    static config = {
        /** @member {String} className='AgentOS.view.fleet.detail.SeatWindowTargetContainer' @protected */
        className: 'AgentOS.view.fleet.detail.SeatWindowTargetContainer',
        /** @member {String} ntype='fm-seat-window-target' @protected */
        ntype: 'fm-seat-window-target',
        /** @member {String[]} baseCls=['fm-seat-window-target'] */
        baseCls: ['fm-seat-window-target'],
        /** @member {String[]} additionalThemeFiles=['AgentOS.view.fleet.mailbox.Chips'] */
        additionalThemeFiles: ['AgentOS.view.fleet.mailbox.Chips'],
        /** @member {Function|null} bridgeResolver_=null
         * @reactive */
        bridgeResolver_: null,
        /** @member {Object|null} record_=null
         * @reactive */
        record_: null,
        /** @member {String|null} rosterState_=null
         * @reactive */
        rosterState_: null,
        /** @member {Object} layout={ntype:'vbox',align:'stretch'}
         * @reactive */
        layout: {ntype: 'vbox', align: 'stretch'},
        /** @member {Object[]} items
         * @reactive */
        items: [
            {ntype: 'component', cls: ['fm-seat-window-heading'], flex: 'none', text: 'Window place'},
            {ntype: 'component', cls: ['fm-seat-window-status'], flex: 'none', reference: 'window-status'},
            {ntype: 'component', cls: ['fm-seat-window-feedback'], flex: 'none', hidden: true, reference: 'window-feedback', vdom: {'aria-live': 'polite'}},
            {
                ntype: 'container', cls: ['fm-seat-window-actions'], flex: 'none', hidden: true,
                layout: {ntype: 'hbox', align: 'center', wrap: 'wrap'}, reference: 'window-actions',
                items : [
                    {module: Button, cls: ['fm-chip', 'fm-seat-window-keep'], flex: 'none', handler: 'up.onKeepPlaceClick', iconCls: 'fa-solid fa-thumbtack', reference: 'window-keep-button', text: 'Keep this place'},
                    {module: Button, cls: ['fm-chip', 'fm-seat-window-apply'], flex: 'none', handler: 'up.onPutWindowBackClick', iconCls: 'fa-solid fa-up-right-from-square', reference: 'window-apply-button', text: 'Put window back'},
                    {module: Button, cls: ['fm-chip', 'fm-seat-window-forget'], flex: 'none', handler: 'up.onForgetPlaceClick', iconCls: 'fa-solid fa-xmark', reference: 'window-forget-button', text: 'Forget place'}
                ]
            }
        ]
    }

    unsupportedBridges  = new WeakSet()
    activeBridge        = null
    feedback            = null
    generation          = 0
    lastReadKey         = null
    lastRecordTargetKey = null
    pendingAction       = null
    windowState         = null

    /** @summary Populates status and controls once constructed and triggers an initial read. */
    onConstructed(...args) {
        super.onConstructed(...args);
        this.lastRecordTargetKey = SeatWindowTarget.targetKey(this.record?.windowTarget, this.record?.agentId?.trim() || '');
        this.applyRecord();
        this.maybeReadWindowState()
    }

    /** @summary Resolves the active Fleet registry bridge, retiring stale state if the bridge swapped. @returns {Object|null} @protected */
    resolveBridge() {
        const bridge = typeof this.bridgeResolver === 'function' ? this.bridgeResolver() : (globalThis.AgentOS?.fleet?.registryBridge ?? null);
        if (this.activeBridge && this.activeBridge !== bridge) {
            this.generation++;
            this.feedback = this.lastReadKey = this.pendingAction = this.windowState = null
        }
        return this.activeBridge = bridge
    }

    /** @summary Clears stale feedback and cached state when another window changes the seat's saved place. @param {Object|null} record @protected */
    syncRecordTarget(record) {
        const agentId = record?.agentId?.trim() || '', key = SeatWindowTarget.targetKey(record?.windowTarget, agentId);
        if (key === this.lastRecordTargetKey) return;
        this.lastRecordTargetKey = key;
        if (this.feedback && this.feedback.targetKey !== key) this.feedback = null;
        if (this.windowState?.agentId === agentId && SeatWindowTarget.targetKey(this.windowState.target, agentId) !== key) {
            this.lastReadKey = this.windowState = null
        }
    }

    /** @summary Resets state on seat switches and tracks target changes on same-seat refreshes. @protected */
    afterSetRecord(value, oldValue) {
        if (oldValue !== undefined) {
            if ((value?.agentId?.trim() || null) !== (oldValue?.agentId?.trim() || null)) {
                this.generation++;
                this.feedback = this.lastReadKey = this.pendingAction = this.windowState = null;
                this.lastRecordTargetKey = SeatWindowTarget.targetKey(value?.windowTarget, value?.agentId?.trim() || '')
            } else {
                this.syncRecordTarget(value)
            }
        }
        this.isConstructed && (this.applyRecord(), this.maybeReadWindowState())
    }

    /** @summary Reconciles bridge swaps and re-reads state when the resolver changes. @protected */
    afterSetBridgeResolver(value, oldValue) {
        oldValue !== undefined && (this.resolveBridge(), this.isConstructed && (this.applyRecord(), this.maybeReadWindowState()))
    }
    /** @summary Repaints and retries any failed initial read when roster freshness returns. @protected */
    afterSetRosterState(value, oldValue) {
        oldValue !== undefined && this.isConstructed && (this.applyRecord(), value !== 'stale' && this.maybeReadWindowState())
    }
    /** @summary Repaints same-record Store mutations in place as well as seat and freshness changes. @param {Object|null} record @param {String|null} [rosterState=this.rosterState] */
    updateRecord(record, rosterState = this.rosterState) {
        if (rosterState !== this.rosterState) this.rosterState = rosterState;
        if (this.record === record) { this.syncRecordTarget(record); this.applyRecord(); this.maybeReadWindowState() }
        else this.record = record
    }

    /** @summary Whether the active bridge exposes the window verbs for a wired desktop seat. @param {Object|null} bridge @param {Object|null} record @returns {Boolean} @protected */
    hasWindowBridge(bridge, record) {
        return Boolean(bridge) && !this.unsupportedBridges.has(bridge)
            && typeof bridge.adoptSeatWindowTarget === 'function' && typeof bridge.applySeatWindowTarget === 'function'
            && typeof bridge.setSeatWindowTarget === 'function' && SourceHealth.normalizeFleetSources(record?.sources).roster.state === 'wired'
    }

    /** @summary Reads live displays and target when selection, target, or recovery demands it. @param {Boolean} [force=false] @returns {Promise<Boolean>} @protected */
    async maybeReadWindowState(force = false) {
        const me = this, record = me.record, agentId = record?.agentId?.trim() || null, bridge = me.resolveBridge();
        if (!agentId || me.rosterState === 'stale' || !SeatWindowTarget.isDesktopHarness(record?.harnessType)
            || !me.hasWindowBridge(bridge, record) || typeof bridge.getSeatWindowState !== 'function') return false;

        const readKey = SeatWindowTarget.targetKey(record?.windowTarget, agentId);
        if (!force && me.lastReadKey === readKey) return false;
        me.lastReadKey = readKey;

        const gen = ++me.generation, outcome = await SeatWindowTarget.invoke(bridge, 'read', agentId);
        if (me.isDestroyed || gen !== me.generation || (me.record?.agentId?.trim() || null) !== agentId || bridge !== me.resolveBridge()) return false;
        if (!outcome.ok) {
            me.lastReadKey = null;
            outcome.unsupported && (me.unsupportedBridges.add(bridge), me.applyRecord());
            return false
        }

        const stateKey = SeatWindowTarget.targetKey(outcome.state.target, agentId);
        me.lastReadKey = stateKey;
        if (me.feedback && me.feedback.targetKey !== stateKey) me.feedback = null;
        me.windowState = outcome.state;
        me.applyRecord();
        return true
    }

    /** @summary Synchronizes section visibility, plain-word status, feedback/tooltip, and button states. @protected */
    applyRecord() {
        const me = this, record = me.record;
        if (!record) { me.hidden = true; return }

        const
            bridge         = me.resolveBridge(),
            agentId        = record.agentId?.trim() || null,
            desktopSeat    = Boolean(agentId) && SeatWindowTarget.isDesktopHarness(record.harnessType),
            wiredRoster    = SourceHealth.normalizeFleetSources(record.sources).roster.state === 'wired',
            unsupported    = Boolean(bridge && me.unsupportedBridges.has(bridge)) && desktopSeat && wiredRoster,
            bridgeWritable = desktopSeat && me.hasWindowBridge(bridge, record),
            view           = SeatWindowTarget.describe({record, unsupported, windowState: me.windowState?.agentId === agentId ? me.windowState : null});

        if ((!desktopSeat && !view.hasTarget && !view.detailReason) || (!bridgeWritable && !unsupported && !view.hasTarget && !view.detailReason && !me.feedback)) {
            me.hidden = true;
            return
        }

        me.hidden = false;
        const
            stale  = me.rosterState === 'stale',
            locked = Boolean(me.pendingAction) || stale || !bridgeWritable,
            line   = pendingLabels[me.pendingAction] ? {text: pendingLabels[me.pendingAction], title: null, tone: 'info'}
                : stale && bridgeWritable            ? {text: 'Roster is stale — refresh before changing the window place.', title: null, tone: 'info'}
                : me.feedback                        ? {text: me.feedback.text, title: me.feedback.title ?? null, tone: me.feedback.tone}
                : {text: view.detailReason || '', title: view.detailTitle, tone: view.detailTone},
            fbEl   = me.getReference('window-feedback');

        me.getReference('window-status').set({cls: ['fm-seat-window-status', ...(view.statusTone === 'saved' ? ['is-saved'] : []), ...(view.statusTone === 'missing' ? ['is-missing'] : [])], text: view.statusText});
        fbEl.set({cls: ['fm-seat-window-feedback', ...(line.tone === 'refused' ? ['is-refused'] : [])], hidden: !line.text, text: line.text});
        fbEl.changeVdomRootKey('title', line.title);

        me.getReference('window-actions').hidden       = !bridgeWritable;
        me.getReference('window-keep-button').disabled   = locked || !view.supported || view.stopped;
        me.getReference('window-apply-button').disabled  = locked || !view.supported || !view.hasTarget || view.stopped || view.displayMissing;
        me.getReference('window-forget-button').disabled = locked || !view.hasTarget
    }

    /** @summary Saves the running seat's current window place. @returns {Promise<Boolean>} */
    onKeepPlaceClick() { return this.runWindowAction('adopt') }
    /** @summary Moves the running seat's window back to its saved place. @returns {Promise<Boolean>} */
    onPutWindowBackClick() { return this.runWindowAction('apply') }
    /** @summary Clears the seat's saved window place. @returns {Promise<Boolean>} */
    onForgetPlaceClick() { return this.runWindowAction('forget') }

    /** @summary Runs one fenced window action: invoke, read again, set the line, and tell the roster. @param {'adopt'|'apply'|'forget'} action @returns {Promise<Boolean>} @protected */
    async runWindowAction(action) {
        const me = this, record = me.record, agentId = record?.agentId?.trim() || null, bridge = me.resolveBridge();
        if (me.pendingAction || !agentId || me.rosterState === 'stale'
            || !SeatWindowTarget.isDesktopHarness(record?.harnessType) || !me.hasWindowBridge(bridge, record)) return false;

        const view = SeatWindowTarget.describe({record, windowState: me.windowState?.agentId === agentId ? me.windowState : null});
        if ((!view.supported && action !== 'forget') || (action !== 'adopt' && !view.hasTarget)
            || (action !== 'forget' && view.stopped) || (action === 'apply' && view.displayMissing)) return false;

        const gen = ++me.generation, current = () => !me.isDestroyed && gen === me.generation && (me.record?.agentId?.trim() || null) === agentId && bridge === me.resolveBridge();
        me.feedback = null;
        me.pendingAction = action;
        me.applyRecord();

        const outcome = await SeatWindowTarget.invoke(bridge, action, agentId);
        if (!current()) return false;
        if (!outcome.ok && outcome.unsupported) me.unsupportedBridges.add(bridge);

        const refreshed = !outcome.unsupported ? await SeatWindowTarget.invoke(bridge, 'read', agentId) : null;
        if (!current()) return false;

        const
            nextState = refreshed?.ok ? refreshed.state : (outcome.state ?? (me.windowState?.agentId === agentId ? me.windowState : null)),
            targetKey = SeatWindowTarget.targetKey(nextState ? nextState.target : record?.windowTarget, agentId),
            matched   = SeatWindowTarget.matchDisplay(nextState?.target ?? outcome.target, nextState?.displays),
            okText    = action === 'adopt' ? 'Current window place saved.'
                : action === 'forget'      ? 'Saved place forgotten.'
                : outcome.alreadyThere     ? "It's there already."
                : matched                  ? `Put window back on ${matched.name?.trim() || 'Connected monitor'}.`
                : 'Window moved back to its saved place.';

        if (refreshed?.ok) me.lastReadKey = targetKey;
        if (nextState) me.windowState = nextState;
        me.pendingAction = null;
        me.feedback      = {targetKey, text: outcome.ok ? okText : outcome.reason, title: outcome.ok ? null : (outcome.title ?? null), tone: outcome.ok ? 'info' : 'refused'};
        me.applyRecord();
        me.fire('windowTargetChanged', {action, agentId, ok: outcome.ok, target: nextState?.target ?? null});
        return outcome.ok
    }
}

export default Neo.setupClass(SeatWindowTargetContainer);
