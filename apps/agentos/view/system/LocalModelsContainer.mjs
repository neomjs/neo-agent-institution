import Button     from '../../../../node_modules/neo.mjs/src/button/Base.mjs';
import Container  from '../../../../node_modules/neo.mjs/src/container/Base.mjs';
import ModelLanes from '../../util/ModelLanes.mjs';

const
    brokenWarningText      = 'The host could not read its local model state file (lms-model-lanes.json) cleanly. Switches are paused until an operator repairs or replaces that file on this host; asked again with the next snapshot.',
    unsupportedWarningText = 'This Fleet server does not report local model state yet. Update the Fleet server to enable local model switches.';

/**
 * @summary Host-scoped local embedding and chat model switches inside the System keeper-view.
 *
 * Reads live state from `getModelLaneState()` and submits changes through `setModelLaneState({lane, enabled})`
 * so Electron main owns the confirmation sheet. Notices expire as soon as observed host state moves on,
 * late toggle replies after a local wait timeout trigger a fresh read, lost Fleet contact clears stale
 * loaded rows and buttons immediately, and in-flight switches use `aria-disabled`/`aria-busy` so keyboard
 * focus stays on the button natively without stealing focus.
 *
 * @class AgentOS.view.system.LocalModelsContainer
 * @extends Neo.container.Base
 */
class LocalModelsContainer extends Container {
    static config = {
        /** @member {String} className='AgentOS.view.system.LocalModelsContainer' */
        className: 'AgentOS.view.system.LocalModelsContainer',
        /** @member {String} ntype='fm-local-models' */
        ntype: 'fm-local-models',
        /** @member {String[]} additionalThemeFiles=['AgentOS.view.fleet.mailbox.Chips'] */
        additionalThemeFiles: ['AgentOS.view.fleet.mailbox.Chips'],
        /** @member {String[]} baseCls=['fm-local-models'] */
        baseCls: ['fm-local-models'],
        /**
         * Bound instance profile id relayed from {@link AgentOS.view.system.Container}.
         * @member {String|null} boundProfileId_=null
         * @reactive
         */
        boundProfileId_: null,
        /** @member {Object[]} items */
        items: [{
            ntype: 'container', cls: ['fm-local-models-head'], flex: 'none', layout: {ntype: 'hbox', align: 'center'},
            items: [
                {ntype: 'component', cls: ['fm-local-models-title'], reference: 'heading', tag: 'h3', text: 'Local models'},
                {ntype: 'component', cls: ['fm-local-models-scope'], reference: 'scope',   text: 'this host · operator control'}
            ]
        },
        {ntype: 'component', cls: ['fm-local-models-warning'], flex: 'none', hidden: true, reference: 'record-warning', text: '', vdom: {role: 'alert'}},
        {ntype: 'component', cls: ['fm-local-models-na'],      flex: 'none', hidden: true, reference: 'not-applicable', text: '', vdom: {role: 'status'}},
        {
            ntype: 'container', cls: ['fm-local-models-rows'], flex: 'none', reference: 'rows',
            items: ModelLanes.laneKeys.map(lane => ({
                ntype: 'container', cls: ['fm-local-model-row', 'is-unknown'], layout: {ntype: 'vbox', align: 'stretch'}, reference: `lane-${lane}-row`, vdom: {tag: 'article', cn: []},
                items: [{
                    ntype: 'container', cls: ['fm-local-model-head'], flex: 'none', layout: {ntype: 'hbox', align: 'center'},
                    items: [
                        {ntype: 'component', cls: ['fm-local-model-title'], flex: 1, reference: `lane-${lane}-title`, tag: 'h4', text: ModelLanes.laneDefinitions[lane].title},
                        {module: Button, cls: ['fm-chip', 'fm-local-model-switch'], flex: 'none', handler: 'up.onSwitchClick', hidden: true, laneKey: lane, reference: `lane-${lane}-switch`, text: '', useRippleEffect: false}
                    ]
                }, {
                    ntype: 'container', cls: ['fm-local-model-meta'], flex: 'none', layout: {ntype: 'hbox', align: 'center'},
                    items: [
                        {ntype: 'component', cls: ['fm-local-model-status', 'is-unknown'], reference: `lane-${lane}-status`, text: 'Unknown'},
                        {ntype: 'component', cls: ['fm-local-model-model'], hidden: true,  reference: `lane-${lane}-model`,  text: ''}
                    ]
                },
                {ntype: 'component', cls: ['fm-local-model-cost'],   flex: 'none', reference: `lane-${lane}-cost`,   tag: 'p', text: ModelLanes.laneDefinitions[lane].costLine},
                {ntype: 'component', cls: ['fm-local-model-notice'], flex: 'none', hidden: true, reference: `lane-${lane}-notice`, tag: 'p', text: ''}]
            }))
        },
        {ntype: 'component', cls: ['fm-sr-only'], flex: 'none', reference: 'live-region', text: '', vdom: {'aria-atomic': 'true', 'aria-live': 'polite', role: 'status'}}],
        /** @member {Object} layout={ntype:'vbox',align:'stretch'} */
        layout: {ntype: 'vbox', align: 'stretch'},
        /**
         * Last observed `getModelLaneState()` payload (raw or normalized). `null` renders honest unknown.
         * @member {Object|null} modelLaneState_=null
         * @reactive
         */
        modelLaneState_: null,
        /**
         * Optional injected wall-clock (epoch ms) for busy-duration tracking; `null` reads `Date.now()`.
         * @member {Number|null} now=null
         */
        now: null,
        /** @member {Object} _vdom */
        _vdom: {tag: 'section', cn: []}
    }

    activeBridge       = null
    busyObservedByLane = {}
    lastReadStatus     = null
    noticesByLane      = {}
    opGen              = 0
    pendingByLane      = {}
    sessionGen         = 0
    timerId            = null
    unsupportedServer  = false

    /**
     * @summary Resets per-instance state and refreshes when System view switches bound profile.
     * @param {String|null} value    Next bound profile id.
     * @param {String|null} oldValue Previous bound profile id.
     * @protected
     */
    afterSetBoundProfileId(value, oldValue) {
        if (oldValue !== undefined && value !== oldValue) {
            this.resetSession(null);
            this.isConstructed && typeof globalThis.AgentOS?.fleet?.registryBridge?.getModelLaneState === 'function' && this.refresh()
        }
    }

    /**
     * @summary Repaints both rows whenever observed model-lane state changes.
     * @param {Object|null} value    Next snapshot.
     * @param {Object|null} oldValue Previous snapshot.
     * @protected
     */
    afterSetModelLaneState(value, oldValue) {
        if (oldValue !== undefined && this.isConstructed) {
            this.busyObservedByLane = ModelLanes.observeBusy(this.busyObservedByLane, ModelLanes.normalizeState(value), this.now ?? Date.now());
            this.applyState()
        }
    }

    /** @summary Projects observed host state, pending transitions, and state-scoped notices into child rows. */
    applyState() {
        let me = this, snapshot = ModelLanes.normalizeState(me.modelLaneState),
            now = me.now ?? Date.now(),
            naBlock = me.getReference('not-applicable'), rowsBox = me.getReference('rows'),
            scopeEl = me.getReference('scope'), warningEl = me.getReference('record-warning'),
            notApp = snapshot?.applicable === false,
            readStatus = me.unsupportedServer ? 'unsupported'
                : (me.lastReadStatus === 'unanswered' ? 'unanswered' : (me.lastReadStatus === 'no-bridge' || typeof globalThis.AgentOS?.fleet?.registryBridge?.getModelLaneState !== 'function' ? 'no-bridge' : 'unanswered'));

        if (!naBlock || !rowsBox || !warningEl) return;
        if (scopeEl) scopeEl.text = notApp ? 'this host' : 'this host · operator control';

        if (notApp) {
            naBlock.set({hidden: false, text: ModelLanes.notApplicableCopy});
            rowsBox.hidden = warningEl.hidden = true;
            me.set({busyObservedByLane: {}, noticesByLane: {}});
            return
        }

        let warningText = snapshot?.brokenRecord ? brokenWarningText : (me.unsupportedServer && !snapshot ? unsupportedWarningText : null);
        naBlock.hidden = true;
        rowsBox.hidden = false;
        warningEl.set({hidden: !warningText, text: warningText ?? ''});

        ModelLanes.laneKeys.forEach(lane => {
            let pending = me.pendingByLane[lane], ref = part => me.getReference(`lane-${lane}-${part}`);
            if (pending?.phase === 'settling' && ModelLanes.isTransitionSettled({lane, snapshot, targetEnabled: pending.targetEnabled})) {
                delete me.pendingByLane[lane];
                delete me.noticesByLane[lane];
                me.getReference('live-region').text = `${ModelLanes.laneDefinitions[lane].shortName} model is now ${pending.targetEnabled ? 'loaded' : 'off'}.`
            }
            if (me.noticesByLane[lane]?.stateKey !== ModelLanes.laneStateKey(lane, snapshot)) delete me.noticesByLane[lane];

            let d = ModelLanes.describeLane({busyObserved: me.busyObservedByLane[lane] ?? null, lane, options: {now}, pending: me.pendingByLane[lane] ?? null, readStatus, snapshot}),
                row = ref('row'), statusEl = ref('status'), costEl = ref('cost'), noticeEl = ref('notice'), btn = ref('switch'),
                notice = me.noticesByLane[lane] ?? null;
            if (!row || !statusEl || !costEl || !noticeEl || !btn) return;

            row.cls = ['fm-local-model-row', d.tone];
            statusEl.set({cls: ['fm-local-model-status', d.tone], text: d.statusText});
            statusEl.changeVdomRootKey('title', d.statusTitle ?? null);
            ref('model')?.set({hidden: !d.modelText, text: d.modelText ?? ''});
            btn.set({ariaLabel: d.actionAriaLabel ?? null, disabled: d.disabled, hidden: !d.actionVisible, text: d.actionLabel ?? ''});
            btn.toggleCls('is-pending', d.busy);
            btn.changeVdomRootKey('aria-describedby', d.actionVisible ? `${statusEl.id} ${costEl.id}` : null);
            btn.changeVdomRootKey('aria-disabled', d.busy ? 'true' : null);
            btn.changeVdomRootKey('aria-busy', d.busy ? 'true' : null);
            noticeEl.set({cls: ['fm-local-model-notice', ...(notice?.tone ? [notice.tone] : [])], hidden: !notice, text: notice?.text ?? ''})
        })
    }

    /**
     * @summary Releases timers and invalidates in-flight operations on destroy.
     * @param {...*} args Destroy forwarding arguments.
     */
    destroy(...args) {
        this.resetSession(null);
        this.activeBridge = null;
        super.destroy(...args)
    }

    /** @summary Clears stale loaded state and live switches on Fleet contact loss while keeping elapsed prompt-stall counts. */
    markUnanswered() {
        this.resetSession('unanswered', {preserveBusy: true});
        this.isConstructed && this.applyState()
    }

    /**
     * @summary Links landmark `aria-labelledby` attributes, paints initial state, and kicks off the first read.
     * @param {...*} args Construction forwarding arguments.
     */
    onConstructed(...args) {
        super.onConstructed(...args);
        let me = this, heading = me.getReference('heading');
        heading?.id && me.changeVdomRootKey('aria-labelledby', heading.id);
        ModelLanes.laneKeys.forEach(lane => {
            let row = me.getReference(`lane-${lane}-row`), title = me.getReference(`lane-${lane}-title`);
            row && title?.id && row.changeVdomRootKey('aria-labelledby', title.id)
        });
        me.busyObservedByLane = ModelLanes.observeBusy(me.busyObservedByLane, ModelLanes.normalizeState(me.modelLaneState), me.now ?? Date.now());
        me.applyState();
        typeof globalThis.AgentOS?.fleet?.registryBridge?.getModelLaneState === 'function' && me.refresh()
    }

    /**
     * @summary Handles click or keyboard activation on one lane's switch button.
     * @param {Object} data Neo button handler payload `{component}`.
     * @returns {Promise<Boolean>} True when the switch request succeeded.
     */
    onSwitchClick(data) {
        return data?.component?.laneKey ? this.toggleLane(data.component.laneKey) : Promise.resolve(false)
    }

    /**
     * @summary Advances the single timer: expires timed-out writes and polls settling lanes.
     * @returns {Promise<void>}
     * @protected
     */
    async onTimerTick() {
        let me = this;
        me.timerId = null;
        if (me.isDestroyed) return;

        let now = Date.now(), needsPoll = false, timedOut = false, live = me.getReference('live-region'),
            expire = (lane, notice, snap) => {
                delete me.pendingByLane[lane];
                me.noticesByLane[lane] = {...notice, stateKey: ModelLanes.laneStateKey(lane, snap)};
                if (live) live.text = notice.text
            };

        ModelLanes.laneKeys.forEach(lane => {
            let p = me.pendingByLane[lane];
            if (p?.phase === 'requesting' && now - p.startedAt >= ModelLanes.writeMs) {
                expire(lane, ModelLanes.describeWriteOutcome({targetEnabled: p.targetEnabled, timedOut: true}), ModelLanes.normalizeState(me.modelLaneState));
                timedOut = true
            } else if (p?.phase === 'settling') needsPoll = true
        });
        if (timedOut) {
            me.applyState();
            typeof globalThis.AgentOS?.fleet?.registryBridge?.getModelLaneState === 'function' && me.refresh()
        }
        if (needsPoll) {
            await me.refresh();
            if (me.isDestroyed) return;
            let snapshot = ModelLanes.normalizeState(me.modelLaneState), afterNow = Date.now(), expired = false;
            ModelLanes.laneKeys.forEach(lane => {
                let p = me.pendingByLane[lane];
                if (p?.phase === 'settling' && afterNow - p.startedAt >= ModelLanes.settleMs) {
                    expire(lane, ModelLanes.describeWriteOutcome({laneData: snapshot?.lanes?.[lane], settleExpired: true, targetEnabled: p.targetEnabled}), snapshot);
                    expired = true
                }
            });
            expired && me.applyState()
        }
        me.scheduleTimer()
    }

    /**
     * @summary Reads live state from `getModelLaneState()` behind the read generation fence.
     * @returns {Promise<Object|null>} Normalized snapshot when read succeeded, else `null`.
     */
    async refresh() {
        let me = this, bridge = globalThis.AgentOS?.fleet?.registryBridge ?? null;
        if (me.activeBridge !== bridge) {
            me.activeBridge && me.resetSession(null);
            me.set({activeBridge: bridge, lastReadStatus: null})
        }
        if (typeof bridge?.getModelLaneState !== 'function') {
            me.set({lastReadStatus: 'no-bridge', modelLaneState: null, unsupportedServer: false});
            me.applyState();
            return null
        }
        let generation = ++me.opGen, read = await ModelLanes.readState(bridge);
        if (me.isDestroyed || generation !== me.opGen || bridge !== (globalThis.AgentOS?.fleet?.registryBridge ?? null)) return null;
        let snapshot = read.ok ? read.snapshot : null;
        me.busyObservedByLane = ModelLanes.observeBusy(me.busyObservedByLane, snapshot, me.now ?? Date.now());
        me.set({lastReadStatus: read.ok ? 'ok' : read.reason, modelLaneState: snapshot, unsupportedServer: read.unsupported});
        me.applyState();
        me.scheduleTimer();
        return snapshot
    }

    /**
     * @summary Cancels the timer, invalidates in-flight reads/writes, and clears transient state.
     * @param {String|null} readStatus                Next `lastReadStatus` token (`null` or `'unanswered'`).
     * @param {Object}      [options={}]              Reset options.
     * @param {Boolean}     [options.preserveBusy=false] Keep elapsed `processingPrompt` observations across transient read loss.
     * @protected
     */
    resetSession(readStatus, {preserveBusy=false}={}) {
        let me = this;
        if (me.timerId !== null) { clearTimeout(me.timerId); me.timerId = null }
        me.opGen++;
        me.sessionGen++;
        me.set({
            ...(preserveBusy ? {} : {busyObservedByLane: {}}),
            lastReadStatus   : readStatus,
            modelLaneState   : null,
            noticesByLane    : {},
            pendingByLane    : {},
            unsupportedServer: false
        })
    }

    /** @summary Schedules or clears the single timer covering active write deadlines and settle polls. */
    scheduleTimer() {
        let me = this, now = Date.now(), nextMs = Infinity;
        if (me.timerId !== null) { clearTimeout(me.timerId); me.timerId = null }
        if (me.isDestroyed) return;
        ModelLanes.laneKeys.forEach(lane => {
            let p = me.pendingByLane[lane];
            if (p?.phase === 'settling') nextMs = Math.min(nextMs, ModelLanes.pollMs);
            else if (p?.phase === 'requesting') nextMs = Math.min(nextMs, Math.max(0, ModelLanes.writeMs - (now - p.startedAt)))
        });
        if (Number.isFinite(nextMs)) me.timerId = setTimeout(() => me.onTimerTick(), nextMs)
    }

    /**
     * @summary Submits one operator-initiated switch toggle for `lane` without supplying `confirmed`.
     * @param {String} lane Model lane key.
     * @returns {Promise<Boolean>} True when the host accepted the change.
     */
    async toggleLane(lane) {
        let me = this, snapshot = ModelLanes.normalizeState(me.modelLaneState),
            bridge = globalThis.AgentOS?.fleet?.registryBridge ?? null, live = me.getReference('live-region'),
            current = snapshot?.applicable === true && !snapshot.brokenRecord && !me.pendingByLane[lane]
                ? ModelLanes.describeLane({busyObserved: me.busyObservedByLane[lane] ?? null, lane, options: {now: me.now ?? Date.now()}, snapshot})
                : null;
        if (!current?.actionVisible || current.disabled || current.busy || typeof current.targetEnabled !== 'boolean') return false;

        let targetEnabled = current.targetEnabled, generation = ++me.opGen, sessionGen = me.sessionGen,
            result = null, error = null;

        delete me.noticesByLane[lane];
        me.set({activeBridge: bridge, pendingByLane: {...me.pendingByLane, [lane]: {generation, phase: 'requesting', startedAt: Date.now(), targetEnabled}}});
        me.applyState();
        me.scheduleTimer();
        if (live) live.text = `${targetEnabled ? 'Turning on' : 'Turning off'} ${ModelLanes.laneDefinitions[lane].shortName} model…`;

        if (typeof bridge?.setModelLaneState !== 'function') error = {fleetWireState: 'unsupported-method'};
        else { try { result = await bridge.setModelLaneState({enabled: targetEnabled, lane}) } catch (err) { error = err } }

        if (me.isDestroyed || sessionGen !== me.sessionGen || bridge !== (globalThis.AgentOS?.fleet?.registryBridge ?? null)) return false;
        if (me.pendingByLane[lane]?.generation !== generation) {
            if (me.pendingByLane[lane]) return false;
            if (me.noticesByLane[lane]?.kind === 'timeout') delete me.noticesByLane[lane];
            let refreshed = await me.refresh();
            if (!error && result?.ok === true && !me.isDestroyed && sessionGen === me.sessionGen && !me.pendingByLane[lane] && refreshed) {
                if (ModelLanes.isTransitionSettled({lane, snapshot: refreshed, targetEnabled})) {
                    if (live) live.text = `${ModelLanes.laneDefinitions[lane].shortName} model is now ${targetEnabled ? 'loaded' : 'off'}.`
                } else {
                    me.pendingByLane[lane] = {generation: ++me.opGen, phase: 'settling', startedAt: Date.now(), targetEnabled};
                    me.applyState();
                    me.scheduleTimer()
                }
            }
            return Boolean(!error && result?.ok === true)
        }
        delete me.pendingByLane[lane];

        if (error || result?.ok !== true) {
            let notice = ModelLanes.describeWriteOutcome({error, result, shellMode: bridge?.credentialIngress === 'shell', targetEnabled});
            if (error?.fleetConnectionState === 'unreachable') me.markUnanswered();
            me.noticesByLane[lane] = {...notice, stateKey: error?.fleetConnectionState === 'unreachable' ? 'unknown' : ModelLanes.laneStateKey(lane, snapshot)};
            me.applyState();
            me.scheduleTimer();
            if (live) live.text = notice.text;
            return false
        }

        let observed = ModelLanes.normalizeState(result);
        me.pendingByLane[lane] = {generation, phase: 'settling', startedAt: Date.now(), targetEnabled};
        observed ? (me.modelLaneState = observed) : me.applyState();
        me.scheduleTimer();
        return true
    }
}

export default Neo.setupClass(LocalModelsContainer);
