import Button     from '../../../../../node_modules/neo.mjs/src/button/Base.mjs';
import Container  from '../../../../../node_modules/neo.mjs/src/container/Base.mjs';
import TextField  from '../../../../../node_modules/neo.mjs/src/form/field/Text.mjs';

/**
 * @class AgentOS.view.fleet.detail.SeatFamilyContainer
 * @extends Neo.container.Base
 *
 * @summary Agent Detail's admitted family facts and explicit operator decisions. The Detail controller
 * owns the selected seat, typed intent and canonical readback. This group renders that readback
 * separately from the seat's harness model settings.
 */
class SeatFamilyContainer extends Container {
    static config = {
        /**
         * @member {String} className='AgentOS.view.fleet.detail.SeatFamilyContainer'
         * @protected
         */
        className: 'AgentOS.view.fleet.detail.SeatFamilyContainer',
        /**
         * @member {String} ntype='fm-seat-family'
         * @protected
         */
        ntype: 'fm-seat-family',
        /**
         * @member {String[]} baseCls=['fm-seat-family']
         */
        baseCls: ['fm-seat-family'],
        /**
         * @member {String[]} additionalThemeFiles=['AgentOS.view.fleet.mailbox.Chips']
         */
        additionalThemeFiles: ['AgentOS.view.fleet.mailbox.Chips'],
        /**
         * The last qualified Fleet read for this group's selected seat.
         * @member {Object|null} detail_=null
         * @reactive
         */
        detail_: null,
        /**
         * Original declaration being corrected.
         * @member {Object|null} correction_=null
         * @reactive
         */
        correction_: null,
        /**
         * Whether the operator opened the confirmation or correction form.
         * @member {Boolean} editing_=false
         * @reactive
         */
        editing_: false,
        /**
         * The current operation and its bounded feedback.
         * @member {Object|null} feedback_=null
         * @reactive
         */
        feedback_: null,
        /**
         * Seat-bound options fetched from the current harness catalog.
         * @member {String[]} modelOptions_=[]
         * @reactive
         */
        modelOptions_: [],
        /**
         * An exact catalog id explicitly selected for this declaration.
         * @member {String|null} proposedModel_=null
         * @reactive
         */
        proposedModel_: null,
        /**
         * @member {Object} layout={ntype:'vbox',align:'stretch'}
         * @reactive
         */
        layout: {ntype: 'vbox', align: 'stretch'},
        /**
         * @member {Object[]} items
         */
        items: [{
            ntype: 'container', cls: ['fm-seat-family-actions'], flex: 'none',
            layout: {ntype: 'hbox', align: 'center', wrap: 'wrap'},
            items: [{
                ntype: 'component', cls: ['fm-seat-family-heading'], flex: 1, text: 'Admitted family'
            }, {
                module: Button, cls: ['fm-chip'], flex: 'none', hidden: true, text: 'Confirm family',
                reference: 'open-family-form', handler: 'up.onOpenFamilyForm'
            }]
        }, {
            ntype: 'component', flex: 'none', reference: 'classification'
        }, {
            ntype: 'component', flex: 'none', reference: 'family-state'
        }, {
            ntype: 'component', flex: 'none', reference: 'affected-seats'
        }, {
            ntype: 'component', flex: 'none', hidden: true, reference: 'family-authority'
        }, {
            ntype: 'component', flex: 'none', hidden: true, reference: 'family-history-note'
        }, {
            ntype: 'container', flex: 'none', hidden: true, layout: {ntype: 'vbox', align: 'stretch'}, reference: 'history'
        }, {
            ntype: 'container', flex: 'none', hidden: true, layout: {ntype: 'vbox', align: 'stretch'}, reference: 'form',
            items: [{
                ntype: 'component', flex: 'none', reference: 'form-heading'
            }, {
                ntype: 'component', flex: 'none', hidden: true, reference: 'vocabulary-count'
            }, {
                ntype: 'container', flex: 'none', hidden: true, layout: {ntype: 'hbox', align: 'center', wrap: 'wrap'}, reference: 'family-choices'
            }, {
                module: TextField, flex: 'none', labelPosition: 'top', labelText: 'Exact family name', reference: 'family-name'
            }, {
                module: TextField, flex: 'none', labelPosition: 'top', labelText: 'Correction reason', reference: 'correction-reason', hidden: true
            }, {
                ntype: 'component', flex: 'none', hidden: true, reference: 'model-proposal'
            }, {
                ntype: 'container', cls: ['fm-seat-family-actions'], flex: 'none',
                layout: {ntype: 'hbox', align: 'center', wrap: 'wrap'},
                items: [{
                    module: Button, cls: ['fm-chip'], flex: 'none', text: 'Read seat models', handler: 'up.onReadSeatModels'
                }, {
                    module: Button, cls: ['fm-chip'], flex: 'none', text: 'Confirm without a model',
                    reference: 'clear-model-proposal', hidden: true, handler: 'up.onClearModelProposal'
                }]
            }, {
                ntype: 'container', flex: 'none', hidden: true, layout: {ntype: 'hbox', align: 'center', wrap: 'wrap'}, reference: 'model-choices'
            }, {
                module: TextField, flex: 'none', labelPosition: 'top', labelText: 'Why no model is attested', reference: 'unattested-reason',
                value : 'No model attested'
            }, {
                ntype: 'container', cls: ['fm-seat-family-actions'], flex: 'none',
                layout: {ntype: 'hbox', align: 'center', wrap: 'wrap'},
                items: [{
                    module: Button, cls: ['fm-chip'], flex: 'none', text: 'Confirm existing family',
                    reference: 'confirm-family', handler: 'up.onConfirmFamily'
                }, {
                    module: Button, cls: ['fm-chip'], flex: 'none', text: 'Confirm new family',
                    reference: 'introduce-family', handler: 'up.onIntroduceFamily'
                }, {
                    module: Button, cls: ['fm-chip'], flex: 'none', text: 'Cancel',
                    handler: 'up.onCancelCorrection'
                }]
            }]
        }, {
            ntype: 'container', cls: ['fm-seat-family-actions'], flex: 'none',
            layout: {ntype: 'hbox', align: 'center', wrap: 'wrap'},
            items: [{
                module: Button, cls: ['fm-chip'], flex: 'none', text: 'Refresh family',
                reference: 'refresh-family', handler: 'up.onRefreshFamily'
            }, {
                module: Button, cls: ['fm-chip'], flex: 'none', text: 'Retry the same request',
                reference: 'retry-family', hidden: true, handler: 'up.onRetryFamily'
            }]
        }, {
            ntype: 'component', flex: 'none', hidden: true, reference: 'feedback', vdom: {role: 'status', 'aria-live': 'polite'}
        }]
    }

    /** @param {...*} args */
    onConstructed(...args) {
        super.onConstructed(...args);
        this.syncFamily()
    }

    /** @param {Object|null} value @param {Object|null} oldValue */
    afterSetDetail(value, oldValue) {
        oldValue !== undefined && this.syncFamily()
    }

    /** @param {Object|null} value @param {Object|null} oldValue */
    afterSetCorrection(value, oldValue) {
        oldValue !== undefined && this.syncFamilyForm()
    }

    /** @param {Boolean} value @param {Boolean} oldValue */
    afterSetEditing(value, oldValue) {
        oldValue !== undefined && this.syncFamilyForm()
    }

    /** @param {Object|null} value @param {Object|null} oldValue */
    afterSetFeedback(value, oldValue) {
        oldValue !== undefined && this.syncFamilyForm()
    }

    /** @param {String[]} value @param {String[]} oldValue */
    afterSetModelOptions(value, oldValue) {
        oldValue !== undefined && this.syncModelOptions()
    }

    /** @param {String|null} value @param {String|null} oldValue */
    afterSetProposedModel(value, oldValue) {
        oldValue !== undefined && this.syncFamilyForm()
    }

    /** @summary Renders only model IDs returned for the shown seat. @protected */
    syncModelOptions() {
        let me = this;

        const choices = me.getReference('model-choices');
        choices.hidden = !me.modelOptions.length;
        choices.removeAll();
        choices.add(me.modelOptions.map(model => ({
            module: Button, cls: ['fm-chip'], flex: 'none', text: model,
            handler: () => {me.proposedModel = model}
        })))
    }

    /**
     * @summary Shows a line only when it has content, leaving no gap for an empty sibling.
     * @param {String} reference
     * @param {String} text
     * @protected
     */
    applyFamilyLine(reference, text) {
        this.getReference(reference).set({text, hidden: !text})
    }

    /**
     * @summary Gives each canonical disposition an operator-readable cause and action.
     * @param {Object|null} detail
     * @returns {String}
     */
    describeState(detail) {
        switch (detail?.state) {
            case 'classified':
                return 'The admitted seats agree on a family.';
            case 'unconfirmed-seat':
                return 'At least one admitted seat has no declaration. Its current operator can confirm it here.';
            case 'ambiguous-seats':
                return 'These seats declare different families. Review each declaration with its current operator.';
            case 'membership-unknown':
                return 'Fleet has no complete membership record yet. Refresh once membership publication completes.';
            case 'proposed':
                return 'This seat is proposed. Refresh once Fleet admits its binding.';
            case 'retirement-pending':
                return 'Fleet is waiting for retirement to finish. Refresh after cleanup completes.';
            default:
                return detail?.code === 'fleet-credential-refused'
                    ? 'Fleet refused this connection’s credential. Reconnect to the Fleet that operates this seat.'
                    : 'Fleet could not read this seat’s admitted family. Refresh to try again.';
        }
    }

    /**
     * @summary Applies the selected projection and preserves original declarations beside later amendments.
     * @protected
     */
    syncFamily() {
        let me = this;
        const {detail} = me,
              classification = detail?.classification,
              known = Array.isArray(detail?.knownFamilies) ? detail.knownFamilies : [...new Set([
                  classification?.family,
                  ...(detail?.affectedSeats ?? []).map(seat => seat.family),
                  ...(detail?.declarationHistory ?? []).flatMap(row => [row.family, row.correction?.family])
              ].filter(Boolean))];

        me.getReference('classification').text = classification?.family
            ? `Effective family: ${classification.family}${classification.origin === 'founding' ? ' (founding roster)' : ''}`
            : 'Effective family: unclassified';
        me.getReference('family-state').text = me.describeState(detail);
        me.applyFamilyLine('affected-seats', detail?.affectedSeats?.length
            ? `Affected seats: ${detail.affectedSeats.map(seat => `${seat.seatId} (${seat.family ?? 'unconfirmed'})`).join(', ')}` : '');
        me.applyFamilyLine('family-authority', detail?.selection && detail.canConfirm !== true
            ? 'Only the current seat operator can confirm a family here.' : '');
        const note = me.getReference('family-history-note');
        note.text = detail?.selection
            ? 'A first confirmation starts a new record from its admission. For reviews from an unclassified interval, use a permitted audited correction or open a pull request after that interval.' : '';
        const count = me.getReference('vocabulary-count'), total = detail?.knownFamilyCount;
        count.hidden = !Number.isInteger(total) || total <= known.length;
        count.text = count.hidden ? '' : `Showing ${known.length} of ${total} known families. You can enter another exact name.`;
        const choices = me.getReference('family-choices');
        choices.hidden = !known.length;
        choices.removeAll();
        choices.add(known.map(family => ({
            module: Button, cls: ['fm-chip'], flex: 'none', text: family,
            handler: () => {me.getReference('family-name').value = family}
        })));
        const declarations = detail?.declarationHistory ?? [];
        if (me.correction) {
            const fresh = detail?.canConfirm ? declarations.find(entry =>
                entry.admissionId === me.correction.admissionId && entry.canCorrect === true) : null;
            fresh ? (me.correction = fresh) : me.onCancelCorrection()
        }

        const history = declarations.flatMap(entry => {
            const amendment = entry.correction ? ` · Corrected to ${entry.correction.family}` : '',
                  recorded = Number.isFinite(entry.since) ? new Date(entry.since).toLocaleString() : '';
            return [{
                ntype: 'component', flex: 'none',
                text : `${entry.admissionId === detail.activeDeclaration?.admissionId ? 'Current declaration' : 'Earlier declaration'}: ${entry.family}${entry.model ? ` · ${entry.model}` : ' · model unattested'}${recorded ? ` · ${recorded}` : ''}${amendment}`
            }, ...(detail.canConfirm && entry.canCorrect ? [{
                module: Button, cls: ['fm-chip'], flex: 'none', text: `Correct ${entry.family} declaration`,
                handler: () => me.onChooseCorrection(entry)
            }] : [])];
        });
        const list = me.getReference('history');
        list.removeAll();
        const rows = history.concat((detail?.correctionHistory ?? []).map(entry => {
            const original = declarations.find(row => row.admissionId === entry.targetAdmissionId);
            return {ntype: 'component', flex: 'none', text:
                `Admitted correction: ${original?.family ?? 'earlier declaration'} → ${entry.family}${entry.model ? ` · ${entry.model}` : ' · model unattested'}`};
        }));
        list.hidden = !rows.length;
        list.add(rows);
        me.syncFamilyForm()
    }

    /**
     * @summary Keeps buttons and fields in step with the current capability and outstanding request.
     * @protected
     */
    syncFamilyForm() {
        let me = this;
        const {correction, detail, editing, feedback} = me,
              ready = detail?.canConfirm === true,
              locked = feedback?.busy === true || feedback?.retryable === true,
              open = ready && editing && !locked,
              action = me.getReference('open-family-form');

        action.hidden = !ready || locked || editing;
        action.changeVdomRootKey('aria-expanded', String(open));
        me.getReference('form').hidden = !open;
        me.getReference('family-history-note').hidden = !detail?.selection || (!open && !detail.declarationHistory?.length);
        me.getReference('form-heading').text = correction
            ? `Correct the ${correction.family} declaration from ${new Date(correction.since).toLocaleString()}`
            : 'Confirm the family for this seat';
        me.getReference('confirm-family').text = correction ? 'Correct to existing family' : 'Confirm existing family';
        me.getReference('introduce-family').text = correction ? 'Correct to new family' : 'Confirm new family';
        me.getReference('correction-reason').hidden = !correction;
        me.getReference('refresh-family').disabled = feedback?.busy === true;
        me.getReference('retry-family').hidden = feedback?.retryable !== true || feedback?.busy === true;
        me.applyFamilyLine('feedback', feedback?.message ?? '');
        me.applyFamilyLine('model-proposal', me.proposedModel ? `Model you will attest: ${me.proposedModel}` : '');
        me.getReference('unattested-reason').hidden = !!me.proposedModel;
        me.getReference('clear-model-proposal').hidden = !me.proposedModel;
    }

    /** @summary Opens the confirmation form without submitting an act. */
    onOpenFamilyForm() {
        let me = this;

        me.editing = true;
        me.getReference('family-name').focus()
    }

    /** @summary Selects an original declaration without submitting an act. */
    onChooseCorrection(entry) {
        if (this.feedback?.busy || this.feedback?.retryable) return;
        let me = this;

        me.set({correction: entry, editing: true});
        me.getReference('family-name').value = entry.correction?.family ?? entry.family;
        me.getReference('correction-reason').value = ''
    }

    /** @summary Closes the form and retires its correction target without making an act. */
    onCancelCorrection() {
        this.set({correction: null, editing: false});
        this.getReference('correction-reason').value = ''
    }

    /** @summary Reads the shown seat’s model options without setting a model or family. */
    onReadSeatModels() {
        this.fire('readSeatFamilyModels')
    }

    /** @summary Explicitly clears the optional attestation for this act. */
    onClearModelProposal() {
        this.proposedModel = null
    }

    /** @summary Requests a fresh projection. */
    onRefreshFamily() {
        this.fire('readSeatFamily')
    }

    /** @summary Requests a retry of the existing immutable act. */
    onRetryFamily() {
        this.fire('retrySeatFamily')
    }

    /** @summary Requests confirmation using an existing family name. */
    onConfirmFamily() {
        this.submitFamily(false)
    }

    /** @summary Makes introducing an exact new family a distinct operator choice. */
    onIntroduceFamily() {
        this.submitFamily(true)
    }

    /**
     * @summary Relays an explicit form intent to Detail's controller.
     * @param {Boolean} newFamily
     */
    submitFamily(newFamily) {
        let me = this;

        me.fire('submitSeatFamily', {
            family           : me.getReference('family-name').value,
            newFamily,
            model            : me.proposedModel,
            targetAdmissionId: me.correction?.admissionId ?? null,
            reason           : me.getReference('correction-reason').value,
            unattestedReason : me.getReference('unattested-reason').value
        })
    }

    /** @summary Retires fields and status from a previously selected seat. */
    resetFamily() {
        let me = this;

        me.set({correction: null, detail: null, editing: false, feedback: null, modelOptions: [], proposedModel: null});
        me.getReference('family-name').value = '';
        me.getReference('correction-reason').value = '';
        me.getReference('unattested-reason').value = 'No model attested'
    }
}

export default Neo.setupClass(SeatFamilyContainer);
