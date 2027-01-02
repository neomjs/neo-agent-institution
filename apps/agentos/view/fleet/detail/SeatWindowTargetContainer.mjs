import Button           from '../../../../../node_modules/neo.mjs/src/button/Base.mjs';
import Container        from '../../../../../node_modules/neo.mjs/src/container/Base.mjs';
import SeatWindowTarget from '../../../util/SeatWindowTarget.mjs';
import SourceHealth     from '../../../util/SourceHealth.mjs';

/**
 * @class AgentOS.view.fleet.detail.SeatWindowTargetContainer
 * @extends Neo.container.Base
 *
 * @summary Agent Detail › Status's window-place section for managed desktop-harness seats: shows
 * the saved monitor-anchored place (or plain-word missing-monitor / placement refusal reason) and
 * exposes three actions — Keep this place (`adoptSeatWindowTarget`), Put window back
 * (`applySeatWindowTarget`), and Forget place (`setSeatWindowTarget({agentId, target: null})`) —
 * with zero coordinate inputs.
 *
 * Stays hidden on non-GUI seats and unwired sample rosters without window facts, and degrades
 * cleanly when connected to an older Brain that does not expose the four Fleet wire verbs.
 */
class SeatWindowTargetContainer extends Container {
    static config = {
        /**
         * @member {String} className='AgentOS.view.fleet.detail.SeatWindowTargetContainer'
         * @protected
         */
        className: 'AgentOS.view.fleet.detail.SeatWindowTargetContainer',
        /**
         * @member {String} ntype='fm-seat-window-target'
         * @protected
         */
        ntype: 'fm-seat-window-target',
        /**
         * @member {String[]} baseCls=['fm-seat-window-target']
         */
        baseCls: ['fm-seat-window-target'],
        /**
         * @member {String[]} additionalThemeFiles=['AgentOS.view.fleet.mailbox.Chips']
         */
        additionalThemeFiles: ['AgentOS.view.fleet.mailbox.Chips'],
        /**
         * Optional test seam resolving the active Fleet registry bridge (`() => bridge`).
         * @member {Function|null} bridgeResolver_=null
         * @reactive
         */
        bridgeResolver_: null,
        /**
         * Bounded status or refusal feedback for the latest operator window action (`{text, tone}`).
         * @member {Object|null} feedback_=null
         * @reactive
         */
        feedback_: null,
        /**
         * Injected wall clock (epoch ms) for deterministic saved-place timestamp tooltips.
         * @member {Number|null} now_=null
         * @reactive
         */
        now_: null,
        /**
         * Currently in-flight window action (`'adopt'|'apply'|'forget'`), or `null` when idle.
         * @member {String|null} pendingAction_=null
         * @reactive
         */
        pendingAction_: null,
        /**
         * The drilled-in `FleetAgent` record (or plain field bag).
         * @member {Object|null} record_=null
         * @reactive
         */
        record_: null,
        /**
         * Same-profile roster freshness (`'cold'|'live'|'stale'`) relayed from Agent Detail.
         * @member {String|null} rosterState_=null
         * @reactive
         */
        rosterState_: null,
        /**
         * Latest normalized `getSeatWindowState` snapshot for the currently shown seat.
         * @member {Object|null} windowState_=null
         * @reactive
         */
        windowState_: null,
        /**
         * @member {Object} layout={ntype:'vbox',align:'stretch'}
         * @reactive
         */
        layout: {ntype: 'vbox', align: 'stretch'},
        /**
         * @member {Object[]} items
         * @reactive
         */
        items: [{
            ntype: 'component',
            cls  : ['fm-seat-window-heading'],
            flex : 'none',
            text : 'Window place'
        }, {
            ntype    : 'component',
            cls      : ['fm-seat-window-status'],
            flex     : 'none',
            reference: 'window-status'
        }, {
            ntype    : 'component',
            cls      : ['fm-seat-window-feedback'],
            flex     : 'none',
            hidden   : true,
            reference: 'window-feedback',
            vdom     : {'aria-live': 'polite'}
        }, {
            ntype    : 'container',
            cls      : ['fm-seat-window-actions'],
            flex     : 'none',
            hidden   : true,
            layout   : {ntype: 'hbox', align: 'center', wrap: 'wrap'},
            reference: 'window-actions',
            items    : [{
                module   : Button,
                cls      : ['fm-chip', 'fm-seat-window-keep'],
                flex     : 'none',
                handler  : 'up.onKeepPlaceClick',
                iconCls  : 'fa-solid fa-thumbtack',
                reference: 'window-keep-button',
                text     : 'Keep this place'
            }, {
                module   : Button,
                cls      : ['fm-chip', 'fm-seat-window-apply'],
                flex     : 'none',
                handler  : 'up.onPutWindowBackClick',
                iconCls  : 'fa-solid fa-up-right-from-square',
                reference: 'window-apply-button',
                text     : 'Put window back'
            }, {
                module   : Button,
                cls      : ['fm-chip', 'fm-seat-window-forget'],
                flex     : 'none',
                handler  : 'up.onForgetPlaceClick',
                iconCls  : 'fa-solid fa-xmark',
                reference: 'window-forget-button',
                text     : 'Forget place'
            }]
        }]
    }

    /**
     * Bridges observed returning `unsupported-method` / `not-wired`, remembered per bridge instance
     * so older planes degrade cleanly while newer planes stay operable after switching.
     * @member {WeakSet<Object>} unsupportedBridges
     * @protected
     */
    unsupportedBridges = new WeakSet()
    /**
     * Bridge bound to the currently in-flight write, if any.
     * @member {Object|null} activeWriteBridge=null
     * @protected
     */
    activeWriteBridge = null
    /**
     * Last bridge used for a window-state read, used to detect bridge swaps.
     * @member {Object|null} lastReadBridge=null
     * @protected
     */
    lastReadBridge = null
    /**
     * Deduplication key for passive `getSeatWindowState` reads (`agentId + target stamp`).
     * @member {String|null} lastReadKey=null
     * @protected
     */
    lastReadKey = null
    /**
     * Generation fence preventing stale `getSeatWindowState` replies from painting another seat.
     * @member {Number} readGeneration=0
     * @protected
     */
    readGeneration = 0
    /**
     * Generation fence preventing stale write replies from mutating another seat or newer action.
     * @member {Number} writeGeneration=0
     * @protected
     */
    writeGeneration = 0

    /**
     * @summary Populates status and controls once constructed and triggers an initial read if eligible.
     * @param {...*} args
     */
    onConstructed(...args) {
        super.onConstructed(...args);
        this.applyRecord();
        this.maybeReadWindowState()
    }

    /**
     * @summary Stable durable seat id for distinguishing seat switches from same-seat refreshes.
     * @param {Object|null} record
     * @returns {String|null}
     * @protected
     */
    seatKey(record) {
        const id = typeof record?.agentId === 'string' ? record.agentId.trim() : '';

        return id || null
    }

    /**
     * @summary Resets transient seat-scoped state when switching to a different seat or clearing selection.
     * @protected
     */
    resetSeatState() {
        let me = this;

        me.readGeneration++;
        me.writeGeneration++;
        me.activeWriteBridge = null;
        me.lastReadBridge    = null;
        me.lastReadKey       = null;
        me.set({
            feedback     : null,
            pendingAction: null,
            windowState  : null
        })
    }

    /**
     * @summary Retires an in-flight read or write if the active Fleet bridge changed underneath the panel.
     * @param {Object|null} [bridge=this.resolveBridge()]
     * @returns {Object|null}
     * @protected
     */
    reconcileBridge(bridge = this.resolveBridge()) {
        let me = this;

        if (me.pendingAction && me.activeWriteBridge && me.activeWriteBridge !== bridge) {
            me.writeGeneration++;
            me.activeWriteBridge = null;
            me.set({
                feedback     : null,
                pendingAction: null
            })
        }

        if (me.lastReadBridge && me.lastReadBridge !== bridge) {
            me.readGeneration++;
            me.lastReadBridge = null;
            me.lastReadKey    = null;
            me.windowState    = null
        }

        return bridge
    }

    /**
     * @summary Resets seat-scoped state on seat switches and preserves state across same-seat refreshes.
     * @param {Object|null} value
     * @param {Object|null} oldValue
     * @protected
     */
    afterSetRecord(value, oldValue) {
        let me = this;

        if (oldValue !== undefined && me.seatKey(value) !== me.seatKey(oldValue)) {
            me.resetSeatState()
        }

        if (me.isConstructed) {
            me.applyRecord();
            me.maybeReadWindowState()
        }
    }

    /** @param {Function|null} value @param {Function|null} oldValue @protected */
    afterSetBridgeResolver(value, oldValue) {
        let me = this;

        if (oldValue !== undefined) {
            me.reconcileBridge();

            if (me.isConstructed) {
                me.applyRecord();
                me.maybeReadWindowState()
            }
        }
    }

    /** @param {String|null} value @param {String|null} oldValue @protected */
    afterSetRosterState(value, oldValue) {
        oldValue !== undefined && this.isConstructed && this.applyRecord()
    }

    /** @param {Number|null} value @param {Number|null} oldValue @protected */
    afterSetNow(value, oldValue) {
        oldValue !== undefined && this.isConstructed && this.applyRecord()
    }

    /** @param {String|null} value @param {String|null} oldValue @protected */
    afterSetPendingAction(value, oldValue) {
        oldValue !== undefined && this.isConstructed && this.applyRecord()
    }

    /** @param {Object|null} value @param {Object|null} oldValue @protected */
    afterSetFeedback(value, oldValue) {
        oldValue !== undefined && this.isConstructed && this.applyRecord()
    }

    /** @param {Object|null} value @param {Object|null} oldValue @protected */
    afterSetWindowState(value, oldValue) {
        oldValue !== undefined && this.isConstructed && this.applyRecord()
    }

    /**
     * @summary Repaints same-record Store mutations in place as well as seat switches and freshness changes.
     * @param {Object|null} record
     * @param {Number|null} [now=this.now]
     * @param {String|null} [rosterState=this.rosterState]
     */
    updateRecord(record, now = this.now, rosterState = this.rosterState) {
        let me = this;

        if (now !== me.now) {
            me.now = now
        }

        if (rosterState !== me.rosterState) {
            me.rosterState = rosterState
        }

        if (me.record === record) {
            me.applyRecord();
            me.maybeReadWindowState()
        } else {
            me.record = record
        }
    }

    /**
     * @summary Resolves the active Fleet registry bridge.
     * @returns {Object|null}
     * @protected
     */
    resolveBridge() {
        return typeof this.bridgeResolver === 'function'
            ? this.bridgeResolver()
            : (globalThis.AgentOS?.fleet?.registryBridge ?? null)
    }

    /**
     * @summary Whether the roster record represents a wired Fleet seat with a desktop GUI harness.
     * @param {Object|null} [record=this.record]
     * @returns {Boolean}
     * @protected
     */
    isEligibleDesktopSeat(record = this.record) {
        return Boolean(this.seatKey(record)) && SeatWindowTarget.isDesktopHarness(record?.harnessType)
    }

    /**
     * @summary Whether the active Fleet bridge exposes the window-target verbs for a wired roster
     * and has not answered `unsupported-method` / `not-wired`.
     * @param {Object|null} [bridge=this.resolveBridge()]
     * @param {Object|null} [record=this.record]
     * @returns {Boolean}
     * @protected
     */
    hasWindowBridge(bridge = this.resolveBridge(), record = this.record) {
        return Boolean(bridge)
            && !this.unsupportedBridges.has(bridge)
            && typeof bridge.adoptSeatWindowTarget === 'function'
            && typeof bridge.applySeatWindowTarget === 'function'
            && typeof bridge.setSeatWindowTarget === 'function'
            && SourceHealth.normalizeFleetSources(record?.sources).roster.state === 'wired'
    }

    /**
     * @summary Whether a window-target action may currently be dispatched.
     * @param {Object|null} [bridge=this.resolveBridge()]
     * @param {Object|null} [record=this.record]
     * @returns {Boolean}
     * @protected
     */
    canWriteWindow(bridge = this.resolveBridge(), record = this.record) {
        return this.rosterState !== 'stale'
            && this.isEligibleDesktopSeat(record)
            && this.hasWindowBridge(bridge, record)
    }

    /**
     * @summary Reads live display catalog + saved target for the shown desktop seat when selection,
     * bridge, or projected target stamp changes. Fenced against seat switches and bridge swaps.
     * @param {Boolean} [force=false] Re-read even if the same seat key was already read.
     * @returns {Promise<Boolean>}
     * @protected
     */
    async maybeReadWindowState(force = false) {
        let me      = this,
            record  = me.record,
            agentId = me.seatKey(record),
            bridge  = me.reconcileBridge();

        if (!agentId || !me.isEligibleDesktopSeat(record) || !me.hasWindowBridge(bridge, record) || typeof bridge.getSeatWindowState !== 'function') {
            return false
        }

        const
            projectedTarget = SeatWindowTarget.normalizeTarget(record?.windowTarget),
            readKey         = `${agentId}|${projectedTarget?.displayUuid ?? ''}|${projectedTarget?.setAt ?? ''}`;

        if (!force && me.lastReadBridge === bridge && me.lastReadKey === readKey) {
            return false
        }

        me.lastReadBridge = bridge;
        me.lastReadKey    = readKey;

        const generation = ++me.readGeneration;
        const outcome    = await SeatWindowTarget.readState(bridge, agentId);

        if (me.isDestroyed || generation !== me.readGeneration) {
            return false
        }

        if (me.seatKey(me.record) !== agentId || bridge !== me.resolveBridge()) {
            return false
        }

        if (!outcome.ok) {
            if (outcome.unsupported && bridge) {
                me.unsupportedBridges.add(bridge);
                me.applyRecord()
            }

            return false
        }

        me.windowState = outcome.state;
        return true
    }

    /**
     * @summary Writes updated `windowTarget` and `windowPlacement` fields back onto the active record.
     * @param {Object}      record
     * @param {Object}      patch `{windowTarget?, windowPlacement?}`
     * @protected
     */
    patchRecord(record, patch) {
        if (!record) return;

        if (typeof record.set === 'function') {
            record.set(patch)
        } else {
            Object.assign(record, patch)
        }
    }

    /**
     * @summary Synchronizes the section visibility, plain-word status, reason/feedback copy, and the
     * three action buttons (`Keep this place`, `Put window back`, `Forget place`).
     * @protected
     */
    applyRecord() {
        let me     = this,
            record = me.record;

        if (!record) {
            me.hidden = true;
            return
        }

        const
            bridge         = me.reconcileBridge(),
            agentId        = me.seatKey(record),
            desktopSeat    = me.isEligibleDesktopSeat(record),
            wiredRoster    = SourceHealth.normalizeFleetSources(record?.sources).roster.state === 'wired',
            unsupported    = Boolean(bridge && me.unsupportedBridges.has(bridge)),
            bridgeWritable = desktopSeat && me.hasWindowBridge(bridge, record),
            recordTarget   = SeatWindowTarget.normalizeTarget(record.windowTarget),
            recordPlace    = SeatWindowTarget.normalizePlacement(record.windowPlacement),
            stateForSeat   = me.windowState?.agentId === agentId ? me.windowState : null,
            view           = SeatWindowTarget.describe({
                now        : me.now,
                record,
                unsupported: unsupported && desktopSeat && wiredRoster,
                windowState: stateForSeat
            });

        // Stay hidden on non-desktop seats and unwired static fixtures that carry no window facts
        if (!desktopSeat && !recordTarget && !recordPlace) {
            me.hidden = true;
            return
        }

        if (!bridgeWritable && !(unsupported && desktopSeat && wiredRoster) && !view.hasTarget && !view.detailReason && !me.feedback) {
            me.hidden = true;
            return
        }

        me.hidden = false;

        const
            stale        = me.rosterState === 'stale',
            busy         = Boolean(me.pendingAction),
            pendingCopy  = me.pendingAction === 'adopt'
                ? 'Saving current window place…'
                : me.pendingAction === 'apply'
                    ? 'Moving seat window back…'
                    : me.pendingAction === 'forget'
                        ? 'Forgetting saved place…'
                        : null,
            staleCopy    = stale && bridgeWritable
                ? 'Roster is stale — refresh before changing the window place.'
                : null,
            feedbackText = pendingCopy || staleCopy || me.feedback?.text || view.detailReason || '',
            feedbackTone = pendingCopy || staleCopy
                ? 'info'
                : (me.feedback ? me.feedback.tone : (view.detailReason ? 'refused' : 'info')),
            statusEl     = me.getReference('window-status'),
            feedbackEl   = me.getReference('window-feedback'),
            actionsEl    = me.getReference('window-actions'),
            keepBtn      = me.getReference('window-keep-button'),
            applyBtn     = me.getReference('window-apply-button'),
            forgetBtn    = me.getReference('window-forget-button');

        statusEl.set({
            cls : [
                'fm-seat-window-status',
                ...(view.statusTone === 'saved' ? ['is-saved'] : []),
                ...(view.statusTone === 'missing' ? ['is-missing'] : [])
            ],
            text: view.statusText
        });
        statusEl.changeVdomRootKey('title', view.statusTitle);

        feedbackEl.set({
            cls   : ['fm-seat-window-feedback', ...(feedbackTone === 'refused' ? ['is-refused'] : [])],
            hidden: !feedbackText,
            text  : feedbackText
        });

        actionsEl.hidden = !bridgeWritable;

        const actionsLocked = busy || stale || !bridgeWritable;

        keepBtn.disabled   = actionsLocked || !view.supported;
        applyBtn.disabled  = actionsLocked || !view.supported || !view.hasTarget;
        forgetBtn.disabled = actionsLocked || !view.hasTarget
    }

    /**
     * @summary Resolves the active seat's current normalized target from fetched state or record projection.
     * @param {Object|null} record
     * @param {String}      agentId
     * @returns {Object|null}
     * @protected
     */
    currentTargetFor(record, agentId) {
        return this.windowState?.agentId === agentId
            ? this.windowState.target
            : SeatWindowTarget.normalizeTarget(record?.windowTarget)
    }

    /**
     * @summary Runs one fenced Fleet window write (`adopt`, `apply`, or `forget`), guarding against
     * concurrent clicks, stale rosters, seat switches, and mid-flight bridge swaps.
     * @param {Object}   options
     * @param {String}   options.action        `'adopt'|'apply'|'forget'`
     * @param {Boolean}  [options.requireTarget=false]
     * @param {Function} options.execute       `(bridge, agentId) => Promise<Object>`
     * @param {Function} options.onSettled     `({agentId, bridge, currentTarget, outcome, record}) => Boolean`
     * @returns {Promise<Boolean>}
     * @protected
     */
    async runFencedWrite({action, requireTarget = false, execute, onSettled}) {
        let me      = this,
            record  = me.record,
            agentId = me.seatKey(record),
            bridge  = me.reconcileBridge();

        if (me.pendingAction || !agentId || !me.canWriteWindow(bridge, record)) {
            return false
        }

        const currentTarget = me.currentTargetFor(record, agentId);

        if (requireTarget && !currentTarget) {
            return false
        }

        const generation = ++me.writeGeneration;

        me.activeWriteBridge = bridge;
        me.set({
            feedback     : null,
            pendingAction: action
        });

        const outcome = await execute(bridge, agentId);

        if (me.isDestroyed || generation !== me.writeGeneration) {
            return false
        }

        if (me.seatKey(me.record) !== agentId || bridge !== me.resolveBridge()) {
            me.writeGeneration++;
            me.activeWriteBridge = null;
            me.set({feedback: null, pendingAction: null});
            return false
        }

        me.activeWriteBridge = null;

        if (!outcome.ok && outcome.unsupported && bridge) {
            me.unsupportedBridges.add(bridge)
        }

        return onSettled({agentId, bridge, currentTarget, outcome, record})
    }

    /**
     * @summary Adopts the running seat's current native window rectangle via `adoptSeatWindowTarget`.
     * @returns {Promise<Boolean>}
     */
    onKeepPlaceClick() {
        let me = this;

        return me.runFencedWrite({
            action : 'adopt',
            execute: (bridge, agentId) => SeatWindowTarget.adopt(bridge, agentId),
            onSettled({agentId, bridge, outcome, record}) {
                if (!outcome.ok) {
                    if (outcome.target !== undefined) {
                        me.patchRecord(record, {windowTarget: outcome.target})
                    }

                    me.set({
                        feedback     : {text: outcome.reason, tone: 'refused'},
                        pendingAction: null
                    });

                    return false
                }

                const
                    nextState = outcome.state,
                    savedCopy = 'Current window place saved.';

                me.lastReadBridge = bridge;
                me.lastReadKey    = `${agentId}|${nextState.target?.displayUuid ?? ''}|${nextState.target?.setAt ?? ''}`;
                me.patchRecord(record, {
                    windowPlacement: nextState.windowPlacement ?? null,
                    windowTarget   : nextState.target
                });
                me.set({
                    feedback     : {text: savedCopy, tone: 'info'},
                    pendingAction: null,
                    windowState  : nextState
                });

                me.fire('windowTargetChanged', {
                    action         : 'adopt',
                    agentId,
                    target         : nextState.target,
                    windowPlacement: nextState.windowPlacement ?? null
                });

                return true
            }
        })
    }

    /**
     * @summary Moves the running seat's window back to its saved place via `applySeatWindowTarget`.
     * Retains the saved target when the monitor is disconnected or placement is refused.
     * @returns {Promise<Boolean>}
     */
    onPutWindowBackClick() {
        let me = this;

        return me.runFencedWrite({
            action       : 'apply',
            requireTarget: true,
            execute      : (bridge, agentId) => SeatWindowTarget.apply(bridge, agentId),
            onSettled({agentId, currentTarget, outcome, record}) {
                const
                    preservedTarget = outcome.target !== undefined ? outcome.target : currentTarget,
                    nextPlacement   = outcome.placement ?? null,
                    baseState       = me.windowState?.agentId === agentId ? me.windowState : null,
                    updatedState    = baseState
                        ? {...baseState, target: preservedTarget, windowPlacement: nextPlacement}
                        : null;

                me.patchRecord(record, {
                    windowPlacement: nextPlacement,
                    windowTarget   : preservedTarget
                });

                if (!outcome.ok) {
                    me.set({
                        feedback     : {text: outcome.reason, tone: 'refused'},
                        pendingAction: null,
                        ...(updatedState ? {windowState: updatedState} : {})
                    });

                    // Quietly refresh live displays so a newly disconnected monitor reflects in the summary
                    if (!outcome.unsupported) {
                        me.maybeReadWindowState(true)
                    }

                    return false
                }

                const
                    matched     = SeatWindowTarget.matchDisplay(preservedTarget, updatedState?.displays),
                    appliedCopy = matched ? `Put window back on ${matched.name}.` : 'Window moved back to its saved place.';

                me.set({
                    feedback     : {text: appliedCopy, tone: 'info'},
                    pendingAction: null,
                    ...(updatedState ? {windowState: updatedState} : {})
                });

                if (!matched) {
                    me.maybeReadWindowState(true)
                }

                me.fire('windowTargetChanged', {
                    action         : 'apply',
                    agentId,
                    target         : preservedTarget,
                    windowPlacement: nextPlacement
                });

                return true
            }
        })
    }

    /**
     * @summary Clears the seat's saved place via `setSeatWindowTarget({agentId, target: null})`.
     * @returns {Promise<Boolean>}
     */
    onForgetPlaceClick() {
        let me = this;

        return me.runFencedWrite({
            action       : 'forget',
            requireTarget: true,
            execute      : (bridge, agentId) => SeatWindowTarget.forget(bridge, agentId),
            onSettled({agentId, bridge, outcome, record}) {
                if (!outcome.ok) {
                    me.set({
                        feedback     : {text: outcome.reason, tone: 'refused'},
                        pendingAction: null
                    });

                    return false
                }

                const
                    baseState = me.windowState?.agentId === agentId ? me.windowState : null,
                    nextState = outcome.state ?? (baseState ? {...baseState, target: null} : null);

                me.lastReadBridge = bridge;
                me.lastReadKey    = `${agentId}||`;
                me.patchRecord(record, {
                    windowPlacement: nextState?.windowPlacement ?? null,
                    windowTarget   : null
                });
                me.set({
                    feedback     : {text: 'Saved place forgotten.', tone: 'info'},
                    pendingAction: null,
                    windowState  : nextState
                });

                me.fire('windowTargetChanged', {
                    action         : 'forget',
                    agentId,
                    target         : null,
                    windowPlacement: nextState?.windowPlacement ?? null
                });

                return true
            }
        })
    }
}

export default Neo.setupClass(SeatWindowTargetContainer);
