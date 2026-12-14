import Button       from '../../../../../node_modules/neo.mjs/src/button/Base.mjs';
import Container    from '../../../../../node_modules/neo.mjs/src/container/Base.mjs';
import TextField    from '../../../../../node_modules/neo.mjs/src/form/field/Text.mjs';
import SeatSleep    from '../../../util/SeatSleep.mjs';
import SourceHealth from '../../../util/SourceHealth.mjs';

/**
 * @class AgentOS.view.fleet.detail.SeatSleepContainer
 * @extends Neo.container.Base
 *
 * @summary Agent Detail › Status's intentional sleep section: shows the seat's calm resting status
 * (`who_is_online.asleep` / `row.sleep`) and lets the operator put an awake seat to sleep (`Sleep until…`
 * presets, custom UTC/local timestamp, optional reason, and high-priority early-wake toggle) or wake a
 * sleeping seat early (`Wake now`) via the Fleet `setSeatSleep` wire verb.
 *
 * Read-only sleeping status renders immediately even when connected to an older Brain without
 * `setSeatSleep`; write controls degrade cleanly when the bridge lacks the verb or answers
 * `unsupported-method` / `not-wired`.
 */
class SeatSleepContainer extends Container {
    static config = {
        /**
         * @member {String} className='AgentOS.view.fleet.detail.SeatSleepContainer'
         * @protected
         */
        className: 'AgentOS.view.fleet.detail.SeatSleepContainer',
        /**
         * @member {String} ntype='fm-seat-sleep'
         * @protected
         */
        ntype: 'fm-seat-sleep',
        /**
         * @member {String[]} baseCls=['fm-seat-sleep']
         */
        baseCls: ['fm-seat-sleep'],
        /**
         * @member {String[]} additionalThemeFiles=['AgentOS.view.fleet.mailbox.Chips']
         */
        additionalThemeFiles: ['AgentOS.view.fleet.mailbox.Chips'],
        /**
         * Optional test seam resolving the Fleet registry bridge (`() => bridge`).
         * @member {Function|null} bridgeResolver=null
         */
        bridgeResolver: null,
        /**
         * Whether the inline "Sleep until…" preset & custom picker is open.
         * @member {Boolean} pickerOpen_=false
         * @reactive
         */
        pickerOpen_: false,
        /**
         * Injected wall clock (epoch ms) for deterministic timestamp formatting and preset calculation.
         * @member {Number|null} now_=null
         * @reactive
         */
        now_: null,
        /**
         * Whether a `setSeatSleep` request is currently in flight for this seat.
         * @member {Boolean} pending_=false
         * @reactive
         */
        pending_: false,
        /**
         * The drilled-in `FleetAgent` record (or plain field bag).
         * @member {Object|null} record_=null
         * @reactive
         */
        record_: null,
        /**
         * Whether timed sleep permits unread high-priority 1:1 DMs to wake the seat early.
         * @member {Boolean} wakeEarly_=true
         * @reactive
         */
        wakeEarly_: true,
        /**
         * Bounded status/refusal feedback for the last sleep/wake write attempt.
         * @member {String|null} feedback_=null
         * @reactive
         */
        feedback_: null,
        /**
         * @member {Object} layout={ntype:'vbox',align:'stretch'}
         * @reactive
         */
        layout: {ntype: 'vbox', align: 'stretch'},
        /**
         * @member {Object[]} items
         */
        items: [{
            ntype : 'container',
            cls   : ['fm-seat-sleep-head'],
            flex  : 'none',
            layout: {ntype: 'hbox', align: 'center'},
            items : [{
                ntype: 'component',
                cls  : ['fm-seat-sleep-heading'],
                flex : 1,
                text : 'Sleep'
            }, {
                module   : Button,
                cls      : ['fm-chip', 'fm-seat-sleep-trigger'],
                flex     : 'none',
                handler  : 'up.onTogglePickerClick',
                hidden   : true,
                iconCls  : 'fa-solid fa-moon',
                reference: 'sleep-until-button',
                text     : 'Sleep until…'
            }, {
                module   : Button,
                cls      : ['fm-chip', 'fm-seat-sleep-wake'],
                flex     : 'none',
                handler  : 'up.onWakeNowClick',
                hidden   : true,
                iconCls  : 'fa-solid fa-sun',
                reference: 'wake-now-button',
                text     : 'Wake now'
            }]
        }, {
            ntype    : 'component',
            cls      : ['fm-seat-sleep-status'],
            flex     : 'none',
            reference: 'sleep-status'
        }, {
            ntype    : 'container',
            cls      : ['fm-seat-sleep-picker'],
            flex     : 'none',
            hidden   : true,
            layout   : {ntype: 'vbox', align: 'stretch'},
            reference: 'sleep-picker',
            items    : [{
                ntype : 'container',
                cls   : ['fm-seat-sleep-presets'],
                flex  : 'none',
                layout: {ntype: 'hbox', align: 'center', wrap: 'wrap'},
                items : SeatSleep.PRESETS.map(preset => ({
                    module   : Button,
                    cls      : ['fm-chip', 'fm-seat-sleep-preset'],
                    flex     : 'none',
                    handler  : 'up.onPresetClick',
                    presetId : preset.id,
                    reference: `sleep-preset-${preset.id}`,
                    text     : preset.text
                }))
            }, {
                ntype : 'container',
                cls   : ['fm-seat-sleep-options'],
                flex  : 'none',
                layout: {ntype: 'hbox', align: 'center', wrap: 'wrap'},
                items : [{
                    module   : Button,
                    cls      : ['fm-chip', 'fm-seat-sleep-early-toggle'],
                    flex     : 'none',
                    handler  : 'up.onToggleWakeEarlyClick',
                    iconCls  : 'fa-solid fa-bell',
                    pressed  : true,
                    reference: 'sleep-early-toggle',
                    text     : 'Early high-priority wakes: on'
                }]
            }, {
                ntype : 'container',
                cls   : ['fm-seat-sleep-custom'],
                flex  : 'none',
                layout: {ntype: 'vbox', align: 'stretch'},
                items : [{
                    module         : TextField,
                    clearable      : true,
                    cls            : ['fm-seat-sleep-input'],
                    labelPosition  : 'top',
                    labelText      : 'Reason (optional)',
                    placeholderText: 'e.g. budget, nightshift',
                    reference      : 'sleep-reason-input'
                }, {
                    module         : TextField,
                    clearable      : true,
                    cls            : ['fm-seat-sleep-input'],
                    labelPosition  : 'top',
                    labelText      : 'Custom wake time (UTC ISO)',
                    placeholderText: 'e.g. 2026-12-15T08:00:00Z',
                    reference      : 'sleep-custom-input'
                }, {
                    ntype : 'container',
                    cls   : ['fm-seat-sleep-custom-actions'],
                    flex  : 'none',
                    layout: {ntype: 'hbox', align: 'center', wrap: 'wrap'},
                    items : [{
                        module   : Button,
                        cls      : ['fm-chip', 'fm-seat-sleep-apply'],
                        flex     : 'none',
                        handler  : 'up.onApplyCustomClick',
                        reference: 'sleep-custom-apply',
                        text     : 'Sleep until custom time'
                    }, {
                        module   : Button,
                        cls      : ['fm-chip'],
                        flex     : 'none',
                        handler  : 'up.onCancelPickerClick',
                        reference: 'sleep-picker-cancel',
                        text     : 'Cancel'
                    }]
                }]
            }]
        }, {
            ntype    : 'component',
            cls      : ['fm-seat-sleep-feedback'],
            flex     : 'none',
            hidden   : true,
            reference: 'sleep-feedback',
            vdom     : {'aria-live': 'polite'}
        }]
    }

    /**
     * Bridges observed returning `unsupported-method` / `not-wired`, so write controls stay degraded
     * for that bridge without losing capability when the user switches to a newer Fleet plane.
     * @member {WeakSet<Object>} unsupportedBridges
     * @protected
     */
    unsupportedBridges = new WeakSet()
    /**
     * Generation fence preventing a stale reply from painting after seat change or a newer click.
     * @member {Number} writeGeneration=0
     * @protected
     */
    writeGeneration = 0

    /**
     * @summary Populates the sleep status and control visibility once constructed.
     * @param {...*} args
     */
    onConstructed(...args) {
        super.onConstructed(...args);
        this.applyRecord()
    }

    /**
     * @summary Resets transient picker/feedback state when switching seats and repaints.
     * @param {Object|null} value
     * @param {Object|null} oldValue
     * @protected
     */
    afterSetRecord(value, oldValue) {
        let me = this;

        if (value?.agentId !== oldValue?.agentId) {
            me.writeGeneration++;
            me.set({
                feedback  : null,
                pending   : false,
                pickerOpen: false
            })
        }

        me.isConstructed && me.applyRecord()
    }

    /** @param {Number|null} value @param {Number|null} oldValue @protected */
    afterSetNow(value, oldValue) {
        oldValue !== undefined && this.isConstructed && this.applyRecord()
    }

    /** @param {Boolean} value @param {Boolean} oldValue @protected */
    afterSetPickerOpen(value, oldValue) {
        oldValue !== undefined && this.isConstructed && this.applyRecord()
    }

    /** @param {Boolean} value @param {Boolean} oldValue @protected */
    afterSetPending(value, oldValue) {
        oldValue !== undefined && this.isConstructed && this.applyRecord()
    }

    /** @param {Boolean} value @param {Boolean} oldValue @protected */
    afterSetWakeEarly(value, oldValue) {
        oldValue !== undefined && this.isConstructed && this.applyRecord()
    }

    /** @param {String|null} value @param {String|null} oldValue @protected */
    afterSetFeedback(value, oldValue) {
        oldValue !== undefined && this.isConstructed && this.applyRecord()
    }

    /**
     * @summary Repaints same-record Store updates as well as seat switches.
     * @param {Object|null} record
     * @param {Number|null} [now=this.now]
     */
    updateRecord(record, now = this.now) {
        let me = this;

        if (now !== me.now) {
            me.now = now
        }

        if (me.record === record) {
            me.applyRecord()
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
     * @summary Whether the currently connected Fleet bridge is wired for this record and supports `setSeatSleep`.
     * @param {Object|null} [bridge=this.resolveBridge()]
     * @param {Object|null} [record=this.record]
     * @returns {Boolean}
     * @protected
     */
    canWriteSleep(bridge = this.resolveBridge(), record = this.record) {
        return typeof bridge?.setSeatSleep === 'function'
            && !this.unsupportedBridges.has(bridge)
            && SourceHealth.normalizeFleetSources(record?.sources).roster.state === 'wired'
    }

    /**
     * @summary Synchronizes the resting status line, Sleep/Wake controls, and feedback line from
     * the current record and bridge capability.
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
            now          = Number.isFinite(me.now) ? me.now : Date.now(),
            sleepView    = SeatSleep.describe(record.sleep, {now}),
            sleeping     = Boolean(sleepView),
            target       = SeatSleep.identityOf(record),
            bridge       = me.resolveBridge(),
            writable     = Boolean(target) && me.canWriteSleep(bridge, record),
            feedbackText = me.pending ? 'Saving sleep change…' : (me.feedback || '');

        if (!sleeping && !writable && !feedbackText) {
            me.hidden = true;
            return
        }

        me.hidden = false;

        const
            disabled   = me.pending,
            statusEl   = me.getReference('sleep-status'),
            sleepBtn   = me.getReference('sleep-until-button'),
            wakeBtn    = me.getReference('wake-now-button'),
            pickerEl   = me.getReference('sleep-picker'),
            earlyBtn   = me.getReference('sleep-early-toggle'),
            feedbackEl = me.getReference('sleep-feedback');

        statusEl.set({
            cls : ['fm-seat-sleep-status', ...(sleeping ? ['is-sleeping'] : [])],
            text: sleeping
                ? `☾ ${sleepView.detailText}`
                : writable
                    ? 'Awake — normal and high-priority wakes deliver as usual.'
                    : 'Awake.'
        });
        statusEl.changeVdomRootKey('title', sleepView?.title ?? null);
        statusEl.changeVdomRootKey('aria-label', sleepView?.ariaLabel ?? null);

        sleepBtn.set({
            disabled,
            hidden : sleeping || !writable,
            pressed: !sleeping && me.pickerOpen
        });
        sleepBtn.changeVdomRootKey('aria-expanded', sleeping || !writable ? null : String(me.pickerOpen));

        wakeBtn.set({
            disabled,
            hidden: !sleeping || !writable
        });

        pickerEl.hidden = sleeping || !writable || !me.pickerOpen;

        SeatSleep.PRESETS.forEach(preset => {
            const btn = me.getReference(`sleep-preset-${preset.id}`);

            btn && (btn.disabled = disabled)
        });

        earlyBtn.set({
            disabled,
            iconCls: me.wakeEarly ? 'fa-solid fa-bell' : 'fa-solid fa-bell-slash',
            pressed: me.wakeEarly,
            text   : me.wakeEarly ? 'Early high-priority wakes: on' : 'Early high-priority wakes: muted'
        });
        earlyBtn.changeVdomRootKey('aria-pressed', String(me.wakeEarly));

        const applyBtn = me.getReference('sleep-custom-apply'),
              cancelBtn = me.getReference('sleep-picker-cancel');

        applyBtn && (applyBtn.disabled = disabled);
        cancelBtn && (cancelBtn.disabled = disabled);

        feedbackEl.set({
            hidden: !feedbackText,
            text  : feedbackText
        })
    }

    /**
     * @summary Opens or closes the inline sleep-window picker.
     */
    onTogglePickerClick() {
        let me = this;

        me.set({
            feedback  : null,
            pickerOpen: !me.pickerOpen
        })
    }

    /**
     * @summary Closes the inline sleep-window picker without writing.
     */
    onCancelPickerClick() {
        this.set({
            feedback  : null,
            pickerOpen: false
        })
    }

    /**
     * @summary Toggles whether high-priority 1:1 DMs may wake a timed sleep window early.
     */
    onToggleWakeEarlyClick() {
        this.wakeEarly = !this.wakeEarly
    }

    /**
     * @summary Executes one preset from {@link AgentOS.util.SeatSleep.PRESETS}.
     * @param {Object} data Button handler payload `{component}`.
     * @returns {Promise<Boolean>}
     */
    onPresetClick(data) {
        let me     = this,
            preset = SeatSleep.PRESETS.find(item => item.id === data?.component?.presetId),
            now    = Number.isFinite(me.now) ? me.now : Date.now(),
            wakeAt = SeatSleep.presetWakeAt(preset, now);

        if (!wakeAt) return Promise.resolve(false);

        const reason = me.readReasonInput();

        return me.submitSleepChange({
            action: 'sleep',
            wakeAt,
            ...(wakeAt !== 'operator' ? {wakeEarly: me.wakeEarly} : {}),
            ...(reason ? {reason} : {})
        })
    }

    /**
     * @summary Submits a custom UTC/ISO timestamp entered in the inline picker.
     * @returns {Promise<Boolean>}
     */
    onApplyCustomClick() {
        let me     = this,
            raw    = String(me.getReference('sleep-custom-input')?.value ?? '').trim(),
            wakeAt = SeatSleep.normalizeWakeAt(raw);

        if (!wakeAt) {
            me.feedback = 'Enter a valid ISO timestamp (e.g. 2026-12-15T08:00:00Z) or "operator".';
            return Promise.resolve(false)
        }

        const now = Number.isFinite(me.now) ? me.now : Date.now();

        if (wakeAt !== 'operator' && Date.parse(wakeAt) <= now) {
            me.feedback = 'Wake time must be in the future.';
            return Promise.resolve(false)
        }

        const reason = me.readReasonInput();

        return me.submitSleepChange({
            action: 'sleep',
            wakeAt,
            ...(wakeAt !== 'operator' ? {wakeEarly: me.wakeEarly} : {}),
            ...(reason ? {reason} : {})
        })
    }

    /**
     * @summary Wakes a sleeping seat immediately (`action: 'wake'`).
     * @returns {Promise<Boolean>}
     */
    onWakeNowClick() {
        return this.submitSleepChange({action: 'wake'})
    }

    /**
     * @summary Reads and trims the optional sleep reason field.
     * @returns {String|null}
     * @protected
     */
    readReasonInput() {
        const value = String(this.getReference('sleep-reason-input')?.value ?? '').trim();

        return value || null
    }

    /**
     * @summary Sends one fenced `setSeatSleep` write over the active Fleet bridge, updating the
     * record and emitting `sleepChanged` on acceptance, or surfacing bounded feedback on refusal.
     * @param {Object} payload `{action, wakeAt?, wakeEarly?, reason?}`
     * @returns {Promise<Boolean>}
     * @protected
     */
    async submitSleepChange(payload) {
        let me             = this,
            record         = me.record,
            targetIdentity = SeatSleep.identityOf(record),
            bridge         = me.resolveBridge();

        if (!record || !targetIdentity) return false;

        const generation = ++me.writeGeneration;

        me.set({
            feedback: null,
            pending : true
        });

        const outcome = await SeatSleep.write(bridge, {
            ...payload,
            targetIdentity
        });

        if (me.isDestroyed || generation !== me.writeGeneration || me.record?.agentId !== record.agentId || bridge !== me.resolveBridge()) {
            return false
        }

        if (!outcome.ok) {
            if (outcome.unsupported && bridge) {
                me.unsupportedBridges.add(bridge)
            }

            me.set({
                feedback  : outcome.reason,
                pending   : false,
                pickerOpen: outcome.unsupported ? false : me.pickerOpen
            });

            return false
        }

        const nextSleep = SeatSleep.normalize(outcome.seatSleep);

        if (typeof record.set === 'function') {
            record.set({sleep: nextSleep})
        } else {
            record.sleep = nextSleep
        }

        me.set({
            feedback  : null,
            pending   : false,
            pickerOpen: false
        });
        me.applyRecord();
        me.fire('sleepChanged', {
            action        : payload.action,
            agentId       : record.agentId,
            seatSleep     : outcome.seatSleep,
            sleep         : nextSleep,
            targetIdentity
        });

        return true
    }
}

export default Neo.setupClass(SeatSleepContainer);
