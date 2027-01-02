import Button     from '../../../../node_modules/neo.mjs/src/button/Base.mjs';
import Container  from '../../../../node_modules/neo.mjs/src/container/Base.mjs';
import ModelLanes from '../../util/ModelLanes.mjs';

/**
 * @summary Host-scoped local model switches (embedding and chat) inside the System keeper-view.
 *
 * Reads live state from `getModelLaneState()` and submits operator-authorized changes via
 * `setModelLaneState({lane, enabled})`. State always follows observed host truth — clicking a
 * switch enters an explicit pending state (`Turning off…` / `Turning on…`, then `Unloading…` /
 * `Loading…`) without flipping optimistically, and handles `not-confirmed`, `busy`, refusals,
 * errors, and late-change timeouts cleanly in plain words.
 *
 * @class AgentOS.view.system.LocalModelsContainer
 * @extends Neo.container.Base
 */
class LocalModelsContainer extends Container {
    static config = {
        /**
         * @member {String} className='AgentOS.view.system.LocalModelsContainer'
         * @protected
         */
        className: 'AgentOS.view.system.LocalModelsContainer',
        /**
         * @member {String} ntype='fm-local-models'
         * @protected
         */
        ntype: 'fm-local-models',
        /**
         * @member {String[]} additionalThemeFiles=['AgentOS.view.fleet.mailbox.Chips']
         */
        additionalThemeFiles: ['AgentOS.view.fleet.mailbox.Chips'],
        /**
         * Whether constructing this view automatically reads `getModelLaneState()` when a bridge is present.
         * @member {Boolean} autoLoad=true
         */
        autoLoad: true,
        /**
         * @member {String[]} baseCls=['fm-local-models']
         */
        baseCls: ['fm-local-models'],
        /**
         * Bound instance profile id relayed from {@link AgentOS.view.system.Container}; a profile switch
         * retires in-flight requests and refreshes against the new bridge.
         * @member {String|null} boundProfileId_=null
         * @reactive
         */
        boundProfileId_: null,
        /**
         * Optional test seam resolving the active Fleet registry bridge (`() => bridge`).
         * @member {Function|null} bridgeResolver_=null
         * @reactive
         */
        bridgeResolver_: null,
        /**
         * @member {Object[]} items
         * @reactive
         */
        items: [{
            ntype : 'container',
            cls   : ['fm-local-models-head'],
            flex  : 'none',
            layout: {ntype: 'hbox', align: 'center'},
            items : [{
                ntype    : 'component',
                cls      : ['fm-local-models-title'],
                reference: 'heading',
                tag      : 'h3',
                text     : 'Local models'
            }, {
                ntype    : 'component',
                cls      : ['fm-local-models-scope'],
                reference: 'scope',
                text     : 'this host · operator control'
            }]
        }, {
            ntype    : 'component',
            cls      : ['fm-local-models-warning'],
            flex     : 'none',
            hidden   : true,
            reference: 'record-warning',
            text     : '',
            vdom     : {role: 'alert'}
        }, {
            ntype    : 'component',
            cls      : ['fm-local-models-na'],
            flex     : 'none',
            hidden   : true,
            reference: 'not-applicable',
            text     : '',
            vdom     : {role: 'status'}
        }, {
            ntype    : 'container',
            cls      : ['fm-local-models-rows'],
            flex     : 'none',
            reference: 'rows',
            items    : ModelLanes.laneKeys.map(lane => ({
                ntype    : 'container',
                cls      : ['fm-local-model-row', 'is-unknown'],
                layout   : {ntype: 'vbox', align: 'stretch'},
                reference: `lane-${lane}-row`,
                vdom     : {tag: 'article', cn: []},
                items    : [{
                    ntype : 'container',
                    cls   : ['fm-local-model-head'],
                    flex  : 'none',
                    layout: {ntype: 'hbox', align: 'center'},
                    items : [{
                        ntype    : 'component',
                        cls      : ['fm-local-model-title'],
                        flex     : 1,
                        reference: `lane-${lane}-title`,
                        tag      : 'h4',
                        text     : ModelLanes.laneDefinitions[lane].title
                    }, {
                        module         : Button,
                        cls            : ['fm-chip', 'fm-local-model-switch'],
                        flex           : 'none',
                        handler        : 'up.onSwitchClick',
                        hidden         : true,
                        laneKey        : lane,
                        reference      : `lane-${lane}-switch`,
                        text           : '',
                        useRippleEffect: false
                    }]
                }, {
                    ntype : 'container',
                    cls   : ['fm-local-model-meta'],
                    flex  : 'none',
                    layout: {ntype: 'hbox', align: 'center'},
                    items : [{
                        ntype    : 'component',
                        cls      : ['fm-local-model-status', 'is-unknown'],
                        reference: `lane-${lane}-status`,
                        text     : 'Unknown'
                    }, {
                        ntype    : 'component',
                        cls      : ['fm-local-model-model'],
                        hidden   : true,
                        reference: `lane-${lane}-model`,
                        text     : ''
                    }]
                }, {
                    ntype    : 'component',
                    cls      : ['fm-local-model-cost'],
                    flex     : 'none',
                    reference: `lane-${lane}-cost`,
                    tag      : 'p',
                    text     : ModelLanes.laneDefinitions[lane].costLine
                }, {
                    ntype    : 'component',
                    cls      : ['fm-local-model-notice'],
                    flex     : 'none',
                    hidden   : true,
                    reference: `lane-${lane}-notice`,
                    tag      : 'p',
                    text     : ''
                }]
            }))
        }, {
            ntype    : 'component',
            cls      : ['fm-sr-only'],
            flex     : 'none',
            reference: 'live-region',
            text     : '',
            vdom     : {'aria-atomic': 'true', 'aria-live': 'polite', role: 'status'}
        }],
        /**
         * @member {Object} layout={ntype:'vbox',align:'stretch'}
         * @reactive
         */
        layout: {ntype: 'vbox', align: 'stretch'},
        /**
         * Last observed `getModelLaneState()` payload (raw or normalized). `null` renders honest unknown.
         * @member {Object|null} modelLaneState_=null
         * @reactive
         */
        modelLaneState_: null,
        /**
         * Injectable wall clock (epoch ms) for deterministic timestamp formatting in tests and visual frames.
         * @member {Number|null} now_=null
         * @reactive
         */
        now_: null,
        /**
         * Polling interval (ms) while awaiting host confirmation after an accepted switch change.
         * @member {Number} settlePollMs=ModelLanes.defaultSettlePollMs
         */
        settlePollMs: ModelLanes.defaultSettlePollMs,
        /**
         * Deadline (ms) before unlocking a row whose host transition has not finished settling.
         * @member {Number} settleTimeoutMs=ModelLanes.defaultSettleTimeoutMs
         */
        settleTimeoutMs: ModelLanes.defaultSettleTimeoutMs,
        /**
         * Timeout (ms) bounding one `setModelLaneState` write (covers confirmation-sheet dwell time).
         * @member {Number} writeTimeoutMs=ModelLanes.defaultWriteTimeoutMs
         */
        writeTimeoutMs: ModelLanes.defaultWriteTimeoutMs,
        /**
         * @member {Object} _vdom
         */
        _vdom: {
            tag: 'section',
            cn : []
        }
    }

    /**
     * Bridge bound to the active read/write session; a bridge swap retires stale operations.
     * @member {Object|null} activeBridge=null
     * @protected
     */
    activeBridge = null
    /**
     * True once at least one bridge read has been attempted, distinguishing live failures from static fixtures.
     * @member {Boolean} hasObservedBridge=false
     * @protected
     */
    hasObservedBridge = false
    /**
     * Outcome token of the latest bridge read (`'ok'`, `'unanswered'`, `'no-bridge'`, `'unsupported'`, or `null`).
     * @member {String|null} lastReadStatus=null
     * @protected
     */
    lastReadStatus = null
    /**
     * Per-lane user-facing notice `{kind, text, tone}` or `null`.
     * @member {Object} noticesByLane={}
     * @protected
     */
    noticesByLane = {}
    /**
     * Per-lane active transition state `{generation, phase, startedAt, targetEnabled}`.
     * @member {Object} pendingByLane={}
     * @protected
     */
    pendingByLane = {}
    /**
     * Monotonic read generation fence so late `getModelLaneState()` replies cannot overwrite newer state.
     * @member {Number} readGeneration=0
     * @protected
     */
    readGeneration = 0
    /**
     * Active settle-poll timer handles keyed by lane.
     * @member {Object} settleTimers={}
     * @protected
     */
    settleTimers = {}
    /**
     * Optional locale/timeZone overrides for deterministic timestamp formatting in tests.
     * @member {Object} timeFormatOptions={}
     * @protected
     */
    timeFormatOptions = {}
    /**
     * True when the active Fleet server answered `unsupported-method` for `getModelLaneState`.
     * @member {Boolean} unsupportedServer=false
     * @protected
     */
    unsupportedServer = false
    /**
     * Monotonic write generation counter keyed by lane.
     * @member {Object} writeGenerationByLane={}
     * @protected
     */
    writeGenerationByLane = {}

    /**
     * @summary Resets per-instance lane state and refreshes when the System view switches bound profile.
     * @param {String|null} value    Next bound profile id.
     * @param {String|null} oldValue Previous bound profile id.
     * @protected
     */
    afterSetBoundProfileId(value, oldValue) {
        let me = this;

        if (oldValue !== undefined && value !== oldValue) {
            me.clearAllPending();
            me.readGeneration++;
            me.set({
                lastReadStatus   : null,
                modelLaneState   : null,
                noticesByLane    : {},
                unsupportedServer: false
            });
            me.isConstructed && typeof me.resolveBridge()?.getModelLaneState === 'function' && me.refresh()
        }
    }

    /**
     * @summary Reconciles bridge identity and refreshes when a test injects or replaces `bridgeResolver`.
     * @param {Function|null} value    Next resolver.
     * @param {Function|null} oldValue Previous resolver.
     * @protected
     */
    afterSetBridgeResolver(value, oldValue) {
        let me = this;

        if (oldValue !== undefined) {
            me.reconcileActiveBridge();
            me.isConstructed && me.applyState()
        }
    }

    /**
     * @summary Repaints both rows and not-applicable state whenever observed model-lane data changes.
     * @param {Object|null} value    Next raw or normalized snapshot.
     * @param {Object|null} oldValue Previous snapshot.
     * @protected
     */
    afterSetModelLaneState(value, oldValue) {
        oldValue !== undefined && this.isConstructed && this.applyState()
    }

    /**
     * @summary Repaints relative timestamps when an injected clock advances.
     * @param {Number|null} value    Next epoch ms.
     * @param {Number|null} oldValue Previous epoch ms.
     * @protected
     */
    afterSetNow(value, oldValue) {
        oldValue !== undefined && this.isConstructed && this.applyState()
    }

    /**
     * @summary Announces a short status message to screen readers through the polite live region.
     * @param {String} message Plain-language announcement text.
     * @protected
     */
    announce(message) {
        let liveRegion = this.isConstructed ? this.getReference('live-region') : null;

        if (liveRegion && typeof message === 'string') {
            liveRegion.text = message
        }
    }

    /**
     * @summary Projects the normalized host state, per-lane pending intents, and notices into child components.
     * @protected
     */
    applyState() {
        let me         = this,
            snapshot   = ModelLanes.normalizeState(me.modelLaneState),
            naBlock    = me.getReference('not-applicable'),
            rowsBox    = me.getReference('rows'),
            scopeEl    = me.getReference('scope'),
            warningEl  = me.getReference('record-warning'),
            notApp     = snapshot?.applicable === false,
            broken     = snapshot?.applicable === true && snapshot.recordHealth?.status === 'broken',
            readStatus = me.resolveReadStatus();

        if (!naBlock || !rowsBox || !warningEl) {
            return
        }

        if (scopeEl) {
            scopeEl.text = notApp ? 'this host' : 'this host · operator control'
        }

        if (notApp) {
            naBlock.set({
                hidden: false,
                text  : ModelLanes.describeNotApplicable(snapshot.reason)
            });
            rowsBox.hidden   = true;
            warningEl.hidden = true;
            return
        }

        naBlock.hidden = true;
        rowsBox.hidden = false;

        if (broken) {
            warningEl.set({
                hidden: false,
                text  : 'The host could not read its local model state file (lms-model-lanes.json) cleanly. Switches are paused until an operator repairs or replaces that file on this host; asked again with the next snapshot.'
            })
        } else if (me.unsupportedServer && !snapshot) {
            warningEl.set({
                hidden: false,
                text  : 'This Fleet server does not report local model state yet. Update the Fleet server to enable local model switches.'
            })
        } else {
            warningEl.hidden = true
        }

        ModelLanes.laneKeys.forEach(lane => {
            let descriptor = ModelLanes.describeLane({
                lane,
                options: {
                    ...me.timeFormatOptions,
                    ...(Number.isFinite(me.now) ? {now: me.now} : {})
                },
                pending: me.pendingByLane[lane] ?? null,
                readStatus,
                snapshot
            });

            me.syncRow(lane, descriptor)
        })
    }

    /**
     * @summary Cancels every active settle timer and clears all pending per-lane transitions.
     * @protected
     */
    clearAllPending() {
        let me = this;

        ModelLanes.laneKeys.forEach(lane => {
            me.clearLaneSettleTimer(lane);
            me.writeGenerationByLane[lane] = (me.writeGenerationByLane[lane] ?? 0) + 1
        });
        me.pendingByLane = {}
    }

    /**
     * @summary Clears the settle-poll timer for one lane, if scheduled.
     * @param {String} lane Model lane key (`'embedding'` or `'chat'`).
     * @protected
     */
    clearLaneSettleTimer(lane) {
        let me = this;

        if (me.settleTimers[lane] != null) {
            clearTimeout(me.settleTimers[lane]);
            delete me.settleTimers[lane]
        }
    }

    /**
     * @summary Releases all settle timers and invalidates in-flight bridge reads/writes on destroy.
     * @param {...*} args Destroy forwarding arguments.
     */
    destroy(...args) {
        let me = this;

        me.readGeneration++;
        me.clearAllPending();
        me.activeBridge = null;
        super.destroy(...args)
    }

    /**
     * @summary Links landmark `aria-labelledby` attributes, renders initial state, and kicks off the first read.
     * @param {...*} args Construction forwarding arguments.
     */
    onConstructed(...args) {
        super.onConstructed(...args);

        let me      = this,
            heading = me.getReference('heading');

        if (heading?.id) {
            me.changeVdomRootKey('aria-labelledby', heading.id)
        }

        ModelLanes.laneKeys.forEach(lane => {
            let row   = me.getReference(`lane-${lane}-row`),
                title = me.getReference(`lane-${lane}-title`);

            if (row && title?.id) {
                row.changeVdomRootKey('aria-labelledby', title.id)
            }
        });

        me.applyState();

        if (me.autoLoad && typeof me.resolveBridge()?.getModelLaneState === 'function') {
            me.refresh()
        }
    }

    /**
     * @summary Handles a click/keyboard activation on one lane's switch button.
     * @param {Object} data Neo button handler payload `{component}`.
     * @returns {Promise<Boolean>} True when the switch request succeeded and settled or started settling.
     */
    onSwitchClick(data) {
        let lane = data?.component?.laneKey;

        return lane ? this.toggleLane(lane) : Promise.resolve(false)
    }

    /**
     * @summary Retires pending transitions and clears stale state if the Fleet bridge swapped underneath this view.
     * @param {Object|null} [bridge=this.resolveBridge()] Current bridge candidate.
     * @returns {Object|null} Active bridge.
     * @protected
     */
    reconcileActiveBridge(bridge=this.resolveBridge()) {
        let me = this;

        if (me.activeBridge !== bridge) {
            if (me.activeBridge) {
                me.clearAllPending();
                me.noticesByLane     = {};
                me.unsupportedServer = false;
                me.readGeneration++
            }

            me.lastReadStatus = null
        }

        me.activeBridge = bridge;
        return bridge
    }

    /**
     * @summary Checks any lane in `settling` phase against a newly observed host snapshot and releases it once settled.
     * @param {Object|null} snapshot Normalized host snapshot.
     * @protected
     */
    reconcileSettlingLanes(snapshot) {
        let me = this;

        ModelLanes.laneKeys.forEach(lane => {
            let pending = me.pendingByLane[lane];

            if (pending?.phase === 'settling' && ModelLanes.isTransitionSettled({
                lane,
                snapshot,
                targetEnabled: pending.targetEnabled
            })) {
                let def = ModelLanes.laneDefinitions[lane];

                me.clearLaneSettleTimer(lane);
                delete me.pendingByLane[lane];
                delete me.noticesByLane[lane];
                me.announce(`${def.shortName} model is now ${pending.targetEnabled ? 'loaded' : 'off'}.`)
            }
        })
    }

    /**
     * @summary Reads live state from `getModelLaneState()` behind the read generation fence and settles any
     * awaiting lane transitions that the host has now confirmed.
     * @returns {Promise<Object|null>} Normalized snapshot when read succeeded, else `null`.
     */
    async refresh() {
        let me     = this,
            bridge = me.reconcileActiveBridge();

        if (typeof bridge?.getModelLaneState !== 'function') {
            me.lastReadStatus = 'no-bridge';

            if (me.hasObservedBridge) {
                me.unsupportedServer = false;
                me.modelLaneState    = null
            }

            me.applyState();
            return null
        }

        let generation = ++me.readGeneration;

        me.hasObservedBridge = true;

        let read = await ModelLanes.readState(bridge);

        if (me.isDestroyed || generation !== me.readGeneration || bridge !== me.resolveBridge()) {
            return null
        }

        me.unsupportedServer = read.unsupported;
        me.lastReadStatus    = read.ok ? 'ok' : read.reason;

        if (read.ok) {
            me.reconcileSettlingLanes(read.snapshot);
            me.modelLaneState = read.snapshot;
            me.applyState();
            return read.snapshot
        }

        me.modelLaneState = null;
        me.applyState();
        return null
    }

    /**
     * @summary Resolves the active Fleet registry bridge via the test seam or `globalThis.AgentOS.fleet.registryBridge`.
     * @returns {Object|null} Active bridge or `null`.
     * @protected
     */
    resolveBridge() {
        return typeof this.bridgeResolver === 'function'
            ? this.bridgeResolver()
            : (globalThis.AgentOS?.fleet?.registryBridge ?? null)
    }

    /**
     * @summary Resolves the read-availability token used for unknown-row status text when no lane snapshot is present.
     * @returns {'no-bridge'|'unanswered'|'unsupported'} Read availability token.
     * @protected
     */
    resolveReadStatus() {
        let me = this;

        if (me.unsupportedServer) {
            return 'unsupported'
        }

        if (me.lastReadStatus === 'no-bridge' || typeof me.resolveBridge()?.getModelLaneState !== 'function') {
            return 'no-bridge'
        }

        return 'unanswered'
    }

    /**
     * @summary Polls `getModelLaneState()` on a bounded interval until the host confirms the lane transition or
     * `settleTimeoutMs` expires (never leaving a switch stuck disabled forever).
     * @param {Object} data            Polling parameters.
     * @param {Object} data.bridge     Bridge instance that accepted the write.
     * @param {Number} data.generation Write generation for this lane.
     * @param {String} data.lane       Model lane key.
     * @protected
     */
    scheduleSettlePoll(data={}) {
        let me                         = this,
            {bridge, generation, lane} = data;

        me.clearLaneSettleTimer(lane);

        me.settleTimers[lane] = setTimeout(async () => {
            delete me.settleTimers[lane];

            let pending = me.pendingByLane[lane];

            if (
                me.isDestroyed ||
                !pending ||
                pending.phase !== 'settling' ||
                pending.generation !== generation ||
                bridge !== me.resolveBridge()
            ) {
                return
            }

            let read = await ModelLanes.readState(bridge);

            if (
                me.isDestroyed ||
                me.pendingByLane[lane]?.generation !== generation ||
                bridge !== me.resolveBridge()
            ) {
                return
            }

            if (read.ok) {
                me.modelLaneState = read.snapshot;

                if (ModelLanes.isTransitionSettled({lane, snapshot: read.snapshot, targetEnabled: pending.targetEnabled})) {
                    let def = ModelLanes.laneDefinitions[lane];

                    delete me.pendingByLane[lane];
                    delete me.noticesByLane[lane];
                    me.applyState();
                    me.announce(`${def.shortName} model is now ${pending.targetEnabled ? 'loaded' : 'off'}.`);
                    return
                }
            }

            let elapsed = Date.now() - pending.startedAt;

            if (elapsed >= me.settleTimeoutMs) {
                let snapshot = ModelLanes.normalizeState(me.modelLaneState),
                    laneData = snapshot?.lanes?.[lane],
                    notice   = pending.targetEnabled
                        ? (laneData?.enabled === true
                            ? {
                                kind: 'saved-on-demand',
                                text: 'Turn-on was saved. The model will load when the host needs it.',
                                tone: 'is-info'
                            }
                            : {
                                kind: 'late-change',
                                text: 'Turn-on was saved, but the host has not confirmed the change yet. Asked again with the next snapshot.',
                                tone: 'is-warn'
                            })
                        : {
                            kind: 'late-change',
                            text: 'Turn-off was saved, but the host is still unloading the model. Asked again with the next snapshot.',
                            tone: 'is-warn'
                        };

                delete me.pendingByLane[lane];
                me.setLaneNotice(lane, notice);
                me.applyState();
                me.announce(notice.text);
                return
            }

            me.applyState();
            me.scheduleSettlePoll({bridge, generation, lane})
        }, me.settlePollMs)
    }

    /**
     * @summary Stores or clears the per-lane user-facing notice.
     * @param {String}      lane   Model lane key (`'embedding'` or `'chat'`).
     * @param {Object|null} notice `{kind, text, tone}` or `null` to clear.
     * @protected
     */
    setLaneNotice(lane, notice) {
        let me = this;

        if (notice) {
            me.noticesByLane = {...me.noticesByLane, [lane]: notice}
        } else {
            let next = {...me.noticesByLane};

            delete next[lane];
            me.noticesByLane = next
        }
    }

    /**
     * @summary Synchronizes one row's status text, tone classes, button affordance, ARIA links, and notice line.
     * @param {String} lane       Model lane key (`'embedding'` or `'chat'`).
     * @param {Object} descriptor Output of {@link AgentOS.util.ModelLanes#describeLane}.
     * @protected
     */
    syncRow(lane, descriptor) {
        let me       = this,
            row      = me.getReference(`lane-${lane}-row`),
            statusEl = me.getReference(`lane-${lane}-status`),
            modelEl  = me.getReference(`lane-${lane}-model`),
            costEl   = me.getReference(`lane-${lane}-cost`),
            noticeEl = me.getReference(`lane-${lane}-notice`),
            btn      = me.getReference(`lane-${lane}-switch`),
            notice   = me.noticesByLane[lane] ?? null;

        if (!row || !statusEl || !costEl || !noticeEl || !btn) {
            return
        }

        row.cls = ['fm-local-model-row', descriptor.tone];

        statusEl.set({
            cls : ['fm-local-model-status', descriptor.tone],
            text: descriptor.statusText
        });
        statusEl.changeVdomRootKey('title', descriptor.statusTitle ?? null);

        if (modelEl) {
            modelEl.set({
                hidden: !descriptor.modelText,
                text  : descriptor.modelText ?? ''
            })
        }

        costEl.text = descriptor.costLine;

        btn.set({
            cls     : ['fm-chip', 'fm-local-model-switch', ...(descriptor.busy ? ['is-pending'] : [])],
            disabled: descriptor.disabled,
            hidden  : !descriptor.actionVisible,
            text    : descriptor.actionLabel ?? ''
        });
        btn.changeVdomRootKey('aria-label', descriptor.actionAriaLabel ?? null);
        btn.changeVdomRootKey('aria-describedby', descriptor.actionVisible ? `${statusEl.id} ${costEl.id}` : null);
        btn.changeVdomRootKey('aria-busy', descriptor.busy ? 'true' : null);

        noticeEl.set({
            cls   : ['fm-local-model-notice', ...(notice?.tone ? [notice.tone] : [])],
            hidden: !notice,
            text  : notice?.text ?? ''
        })
    }

    /**
     * @summary Executes one operator-initiated switch toggle for `lane`, never flipping observed state optimistically.
     * @param {String} lane Model lane key (`'embedding'` or `'chat'`).
     * @returns {Promise<Boolean>} True when the host accepted the change.
     */
    async toggleLane(lane) {
        let me       = this,
            snapshot = ModelLanes.normalizeState(me.modelLaneState),
            bridge   = me.reconcileActiveBridge();

        if (!snapshot || snapshot.applicable !== true || snapshot.recordHealth?.status === 'broken') {
            return false
        }

        if (me.pendingByLane[lane]) {
            return false
        }

        let current = ModelLanes.describeLane({
            lane,
            options: {
                ...me.timeFormatOptions,
                ...(Number.isFinite(me.now) ? {now: me.now} : {})
            },
            snapshot
        });

        if (!current.actionVisible || current.disabled || typeof current.targetEnabled !== 'boolean') {
            return false
        }

        let targetEnabled = current.targetEnabled,
            generation    = (me.writeGenerationByLane[lane] ?? 0) + 1,
            def           = ModelLanes.laneDefinitions[lane];

        me.writeGenerationByLane[lane] = generation;
        me.clearLaneSettleTimer(lane);
        me.setLaneNotice(lane, null);
        me.pendingByLane = {
            ...me.pendingByLane,
            [lane]: {
                generation,
                phase    : 'requesting',
                startedAt: Date.now(),
                targetEnabled
            }
        };
        me.applyState();
        me.announce(`${targetEnabled ? 'Turning on' : 'Turning off'} ${def.shortName} model…`);

        let outcome = await ModelLanes.writeState(bridge, {
            enabled  : targetEnabled,
            lane,
            timeoutMs: me.writeTimeoutMs
        });

        if (
            me.isDestroyed ||
            me.writeGenerationByLane[lane] !== generation ||
            bridge !== me.resolveBridge()
        ) {
            return false
        }

        if (!outcome.ok) {
            let nextPending = {...me.pendingByLane};

            delete nextPending[lane];
            me.pendingByLane = nextPending;
            me.setLaneNotice(lane, outcome.notice);
            me.applyState();
            outcome.notice?.text && me.announce(outcome.notice.text);

            if (outcome.timedOut && typeof bridge?.getModelLaneState === 'function') {
                me.refresh()
            }

            return false
        }

        let observed = outcome.snapshot;

        if (observed) {
            me.modelLaneState = observed
        }

        if (observed && ModelLanes.isTransitionSettled({lane, snapshot: observed, targetEnabled})) {
            let nextPending = {...me.pendingByLane};

            delete nextPending[lane];
            me.pendingByLane = nextPending;
            me.setLaneNotice(lane, null);
            me.applyState();
            me.announce(`${def.shortName} model is now ${targetEnabled ? 'loaded' : 'off'}.`);
            return true
        }

        me.pendingByLane = {
            ...me.pendingByLane,
            [lane]: {
                generation,
                phase    : 'settling',
                startedAt: Date.now(),
                targetEnabled
            }
        };
        me.applyState();
        me.scheduleSettlePoll({bridge, generation, lane});
        return true
    }
}

export default Neo.setupClass(LocalModelsContainer);
