import AgentFreshness    from '../../../util/AgentFreshness.mjs';
import AgentMailboxStore from '../../../store/AgentMailbox.mjs';
import Button            from '../../../../../node_modules/neo.mjs/src/button/Base.mjs';
import Container         from '../../../../../node_modules/neo.mjs/src/container/Base.mjs';
import DetailContainer   from './DetailContainer.mjs';
import MailboxGrid       from './Grid.mjs';
import MailboxSnapshot   from '../../../util/MailboxSnapshot.mjs';
import Splitter          from '../../../../../node_modules/neo.mjs/src/component/Splitter.mjs';

/**
 * @summary Read-only, viewer-admitted Fleet mailbox mirror pane rendering one subject's active
 * A2A inbox, open questions, or expired asks over a buffered grid and companion detail view.
 *
 * **Read-only unless the host owns the inbox.** By default the pane renders zero mutation
 * affordances — no mark-read, no archive, no reply (operator-side mark-read would mutate an
 * agent's own turn-start signal). Selecting a row opens its
 * {@link AgentOS.view.fleet.mailbox.DetailContainer} beside the list; only a host declaring
 * `detailEntry: 'own'` ({@link AgentOS.view.fleet.mailbox.OperatorContainer}) enables inbox
 * actions. Thread-collapse stays view-owned display state, and the title stays countless.
 *
 * Pure envelope recognition, subject-ownership validation, honest-state classification
 * (`unobserved` / `denied` / `degraded` / `empty` / `rows`), row projection, and copy formatting
 * live on {@link AgentOS.util.MailboxSnapshot}. Rows render through
 * {@link AgentOS.view.fleet.mailbox.Grid} fed by a pane-owned {@link AgentOS.store.AgentMailbox}
 * with scroll-edge continuation and no paging chrome; freshness speaks the closed
 * {@link AgentOS.util.AgentFreshness} vocabulary.
 *
 * @class AgentOS.view.fleet.mailbox.Container
 * @extends Neo.container.Base
 */
class MailboxPane extends Container {
    /**
     * How many windows in a row a question list asks for itself when a landed window showed no
     * row: enough to pass a run of unprojectable rows, never a walk through the inbox.
     * @member {Number} EMPTY_WINDOWS=3
     * @static
     */
    static EMPTY_WINDOWS = 3

    static config = {
        /**
         * @member {String} className='AgentOS.view.fleet.mailbox.Container'
         * @protected
         */
        className: 'AgentOS.view.fleet.mailbox.Container',
        /**
         * @member {String} ntype='fm-mailbox-pane'
         * @protected
         */
        ntype: 'fm-mailbox-pane',
        /**
         * The owner's settled action on the open message, passed to the detail. Owner-written.
         * @member {Object|null} actionOutcome_=null
         * @reactive
         */
        actionOutcome_: null,
        /**
         * @member {String[]} baseCls=['fm-mailbox-pane']
         */
        baseCls: ['fm-mailbox-pane'],
        /**
         * Which entry the open message's detail renders ({@link AgentOS.view.fleet.mailbox.DetailContainer#entry}):
         * `observer` is read-only; the host that owns its inbox sets `own`.
         * @member {'own'|'observer'} detailEntry_='observer'
         * @reactive
         */
        detailEntry_: 'observer',
        /**
         * The owner's expired-asks read (`fleetOwnQuestions({expired: true})`): the open read's shape plus `since`,
         * the window's start. `null` = not read yet. Owner-written, never fetched here.
         * @member {Object|null} expired_=null
         * @reactive
         */
        expired_: null,
        /**
         * The mailbox mirror's honest live cadence (ms) — the freshness window the snapshot's
         * `capturedAt` is judged against. Tunable, not contractual.
         * @member {Number} freshnessTtl=60000
         */
        freshnessTtl: 60_000,
        /**
         * The pane head (title + freshness chip) over the state line and the buffered rows grid.
         * @member {Object[]} items
         * @reactive
         */
        items: [{
            // the head is also the host's slot: a host adds its own affordance here by reference
            // (the operator host adds compose), after the title and the freshness chip
            ntype    : 'container',
            cls      : ['fm-pane-head'],
            flex     : 'none',
            layout   : {ntype: 'hbox', align: 'center', wrap: 'wrap'},
            reference: 'mailbox-head',

            items: [{
                ntype    : 'component',
                cls      : ['fm-pane-title'],
                text     : 'A2A Mailbox',
                reference: 'mailbox-title'
            }, {
                ntype    : 'component',
                flex     : 'none',
                reference: 'mailbox-freshness'
            }]
        }, {
            // the honest-state line (unobserved / denied / degraded / empty); hidden in rows mode
            ntype    : 'component',
            cls      : ['fm-mailbox-state'],
            reference: 'mailbox-state'
        }, {
            // the open questions' continuation once the pane's own asks stopped short of the read's end
            module   : Button,
            cls      : ['fm-mailbox-read-on'],
            flex     : 'none',
            hidden   : true,
            reference: 'mailbox-read-on',
            text     : 'read on',
            ui       : 'ghost'
        }, {
            // the list beside the open message: two shares and one, the engine's Splitter between
            ntype    : 'container',
            cls      : ['fm-mailbox-body'],
            flex     : 1,
            hidden   : true,
            layout   : {ntype: 'hbox', align: 'stretch'},
            reference: 'mailbox-body',
            items    : [{
                // the rows body IS the buffered grid: one pooled RowComponent per rendered
                // row, thread collapse delegated inside the grid itself — this pane keeps the honest
                // states, the admission gate and the snapshot projection, and hands the grid its store
                module   : MailboxGrid,
                flex     : 2,
                hidden   : true,
                reference: 'mailbox-rows'
            }, {
                module      : Splitter,
                cls         : ['fm-mailbox-splitter'],
                hidden      : true,
                reference   : 'mailbox-splitter',
                resizeTarget: 'previous'
            }, {
                module   : DetailContainer,
                flex     : 1,
                hidden   : true,
                reference: 'mailbox-detail'
            }]
        }],
        /**
         * The owner's body read of the open message, passed to the detail. Owner-written, never fetched here.
         * @member {Object|null} messageRead_=null
         * @reactive
         */
        messageRead_: null,
        /**
         * Injected wall-clock (ms) for freshness classification; `null` → live `Date.now()`.
         * @member {Number|null} now_=null
         * @reactive
         */
        now_: null,
        /**
         * The owner's open-questions read (`fleetOwnQuestions`): `{state, reason, count, rows, page, capturedAt}`.
         * `null` = not read yet. Owner-written, never fetched here.
         * @member {Object|null} questions_=null
         * @reactive
         */
        questions_: null,
        /**
         * The owner's latest read failed; retained rows are stale even inside their TTL.
         * @member {Boolean} readFailed_=false
         * @reactive
         */
        readFailed_: false,
        /**
         * The drilled-in resident record (or plain field bag) — only `agentId` and `githubUsername`
         * are read, to validate subject ownership and label honest states. `null` = no agent drilled in.
         * @member {Object|null} record_=null
         * @reactive
         */
        record_: null,
        /**
         * One Fleet mailbox-mirror adapter snapshot (`readFleetMailboxMirror` output):
         * `{capability, admission, rows, page}`. `null` = the honest `unobserved` state — the
         * pane NEVER fabricates rows while unwired.
         * @member {Object|null} snapshot_=null
         * @reactive
         */
        snapshot_: null,
        /**
         * Which list the pane shows: `all` mail from the mirror `snapshot`, the viewer's `open` questions from
         * the owner-written `questions` read, or the asks that `expired` unanswered from the owner-written
         * `expired` read. Only a host that owns its inbox switches it.
         * @member {'all'|'open'|'expired'} view_='all'
         * @reactive
         */
        view_: 'all'
    }

    /**
     * The open questions' windows landed in a row without a row to show: the bound of the pane's own asks
     * ({@link EMPTY_WINDOWS}). A window that brings a row starts it over, and so does a switch of list.
     * @member {Number} emptyWindows=0
     * @protected
     */
    emptyWindows = 0
    /**
     * The offset of the window this pane has requested and not yet received, `null` otherwise —
     * the one-request-in-flight gate of {@link #onScrollEdge} and of the open questions' own ask. Cleared by every
     * landed snapshot ({@link #afterSetSnapshot}), whatever its offset.
     * @member {Number|null} pendingOffset=null
     * @protected
     */
    pendingOffset = null
    /**
     * The last projected window's identity (`[view, offset, rows]` fingerprint) — the explicit
     * identical-poll gate: a refresh carrying the same rows skips the projection, so view-owned
     * display state (an expanded thread) survives it.
     * @member {String|null} projectedFingerprint=null
     * @protected
     */
    projectedFingerprint = null
    /**
     * The list whose rows the grid holds (`all` | `open` | `expired`), `null` while it holds none.
     * @member {String|null} projectedView=null
     * @protected
     */
    projectedView = null
    /**
     * The open message's id: the grid's selection, kept here so the detail follows the message
     * across re-projections and closes when a refresh no longer lists it.
     * @member {String|null} selectedMessageId=null
     * @protected
     */
    selectedMessageId = null
    /**
     * The pane-owned row store — created with the pane, destroyed with it (see class summary).
     * @member {AgentOS.store.AgentMailbox|null} store=null
     */
    store = null

    /**
     * Triggered after the actionOutcome config changed.
     * @param {Object|null} value    The new action outcome.
     * @param {Object|null} oldValue The previous action outcome.
     * @protected
     */
    afterSetActionOutcome(value, oldValue) {
        this.isConstructed && this.applyDetail()
    }

    /**
     * Triggered after the detailEntry config changed.
     * @param {String} value    The new detail entry mode.
     * @param {String} oldValue The previous detail entry mode.
     * @protected
     */
    afterSetDetailEntry(value, oldValue) {
        this.isConstructed && this.applyDetail()
    }

    /**
     * Triggered after the owner's expired-asks read landed: it answers the window request in flight.
     * @param {Object|null} value    The new expired-asks read.
     * @param {Object|null} oldValue The previous expired-asks read.
     * @protected
     */
    afterSetExpired(value, oldValue) {
        let me = this;

        me.pendingOffset = null;
        me.isConstructed && me.applySnapshot()
    }

    /**
     * Triggered after the messageRead config changed.
     * @param {Object|null} value    The new message body read.
     * @param {Object|null} oldValue The previous message body read.
     * @protected
     */
    afterSetMessageRead(value, oldValue) {
        this.isConstructed && this.applyDetail()
    }

    /**
     * Triggered after the injected clock changed — freshness is time-relative.
     * @param {Number|null} value    The new wall-clock timestamp (ms).
     * @param {Number|null} oldValue The previous timestamp.
     * @protected
     */
    afterSetNow(value, oldValue) {
        this.isConstructed && this.applyFreshness()
    }

    /**
     * Triggered after the owner's open-questions read landed: it answers the window request in flight.
     * @param {Object|null} value    The new open-questions read.
     * @param {Object|null} oldValue The previous open-questions read.
     * @protected
     */
    afterSetQuestions(value, oldValue) {
        let me = this;

        me.pendingOffset = null;
        me.isConstructed && me.applySnapshot()
    }

    /**
     * @summary Reclassify retained data after the owner's read outcome changes.
     * @param {Boolean} value    Whether the latest read failed.
     * @param {Boolean} oldValue The previous failure flag.
     * @protected
     */
    afterSetReadFailed(value, oldValue) {
        this.isConstructed && this.applyFreshness()
    }

    /**
     * Triggered after the record config changed — the subject label on the honest states follows
     * the drilled-in resident.
     * @param {Object|null} value    The new resident record.
     * @param {Object|null} oldValue The previous resident record.
     * @protected
     */
    afterSetRecord(value, oldValue) {
        this.isConstructed && this.applySnapshot()
    }

    /**
     * Triggered after the snapshot config changed — a new adapter read projects (the first window
     * replaces wholesale; a follow-up window appends), and clears the window request in flight.
     * @param {Object|null} value    The new mirror snapshot.
     * @param {Object|null} oldValue The previous mirror snapshot.
     * @protected
     */
    afterSetSnapshot(value, oldValue) {
        let me = this;

        // whatever landed answers the request in flight; the edge decides whether to ask again
        me.pendingOffset = null;
        me.isConstructed && me.applySnapshot()
    }

    /**
     * Triggered after the list switched: the other list's window request no longer applies.
     * @param {String} value    The new active view (`'all'`, `'open'`, or `'expired'`).
     * @param {String} oldValue The previous view.
     * @protected
     */
    afterSetView(value, oldValue) {
        let me = this;

        me.emptyWindows  = 0;
        me.pendingOffset = null;
        // the question lists keep their read's order; all mail reads newest first
        me.store && (me.store.sorters = AgentMailboxStore.sortersOf(value));
        me.isConstructed && me.applySnapshot()
    }

    /**
     * @summary Hand the detail the open message as the store holds it now, or close it when nothing is
     * open or the pane shows no rows.
     * @protected
     */
    applyDetail() {
        let me     = this,
            detail = me.getReference('mailbox-detail'),
            record = me.getPaneState() === 'rows' && me.selectedMessageId ? me.store.get(me.selectedMessageId) : null;

        me.getReference('mailbox-splitter').hidden = !record;

        detail.set({
            entry         : me.detailEntry,
            hidden        : !record,
            outcome       : me.actionOutcome,
            read          : me.messageRead,
            row           : record ? me.rowOf(record) : null,
            // the open view's read carries no admission block; its viewer is the owner's bound identity
            viewerIdentity: me.snapshot?.admission?.viewerIdentity ?? me.record?.githubUsername ?? null
        })
    }

    /**
     * @summary Age the held observation without projecting rows or issuing a page intent.
     * @protected
     */
    applyFreshness() {
        let me           = this,
            source       = me.listSource,
            observedAt   = me.questionsView ? source?.capturedAt : source?.capability?.capturedAt,
            ledger       = source ? {freshnessTtl: me.freshnessTtl, observedAt, stale: me.readFailed} : null,
            {cls, label} = AgentFreshness.describePaneFreshness(AgentFreshness.classifyPaneFreshness(ledger, me.now ?? Date.now()));

        me.getReference('mailbox-freshness').set({cls, text: label})
    }

    /**
     * @summary Render the snapshot honestly: the freshness chip, window projection, continuation
     * asks, and either the named state line or the rows body — never both, never a fabricated success.
     * @protected
     */
    applySnapshot() {
        let me          = this,
            source      = me.listSource,
            state       = me.getPaneState(),
            rows        = state === 'rows',
            stateCmp    = me.getReference('mailbox-state'),
            rowsGrid    = me.getReference('mailbox-rows'),
            fingerprint = MailboxSnapshot.buildFingerprint({isRows: rows, source, view: me.view});

        me.applyFreshness();

        // Projection: first window replaces wholesale; follow-up windows (offset > 0) extend the
        // held corpus for the same view. Identical-rows polls skip projection so expansion survives.
        if (fingerprint !== me.projectedFingerprint) {
            let extend    = rows && source.page?.offset > 0 && me.projectedView === me.view,
                projected = rows ? MailboxSnapshot.projectWindowRows(source.rows, me.questionsView) : [];

            rowsGrid.applyBags(extend ? rowsGrid.extractBags().concat(projected) : projected, {continuation: extend});
            me.setSilent({
                emptyWindows        : rows && !projected.length ? me.emptyWindows + 1 : 0,
                projectedFingerprint: fingerprint,
                projectedView       : rows ? me.view : null
            })
        }

        // Question-list windows that yielded no projectable rows ask for the next window automatically
        // up to EMPTY_WINDOWS in a row, since the visible edge did not change for scroll continuation.
        if (me.questionsView && rows && !source.rows.length && source.page.hasMore && me.pendingOffset === null && me.emptyWindows <= MailboxPane.EMPTY_WINDOWS) {
            me.pendingOffset = source.page.offset + source.page.limit;
            me.fire('pageRequest', {offset: me.pendingOffset, source: me})
        }

        let shown           = rows && me.store.getCount() > 0,
            {line, stopped} = MailboxSnapshot.resolveStateLine({
                pendingOffset: me.pendingOffset,
                questionsView: me.questionsView,
                rows,
                shown,
                source,
                state
            });

        stateCmp.set({cls: ['fm-mailbox-state', `is-${line ?? state}`], hidden: !line, text: line ? me.getStateText(line) : ''});
        me.getReference('mailbox-read-on').hidden = !stopped;

        // the body leaves the layout with its rows, so a state line keeps the room it had alone
        me.getReference('mailbox-body').hidden = !shown;
        rowsGrid.hidden = !shown;

        // The pane owns the message key; the grid selects the fresh record each projection creates.
        if (me.selectedMessageId) {
            let record = me.store.get(me.selectedMessageId),
                model  = rowsGrid.view.rowSelectionModel;

            if (record) {
                let id = rowsGrid.view.getRecordId(record);

                model.isSelectedRow(id) || model.selectRow(id)
            } else {
                model.deselectAllRows();
                me.selectedMessageId = null
            }
        }

        me.applyDetail()
    }

    /**
     * @summary Whether an automatic first-window replacement can leave the reading window intact.
     * An extended corpus stays held until an explicit first-page intent; a pending page or a
     * scrolled grid likewise defers replacement. The read owner checks again when its answer lands.
     * @returns {Boolean}
     */
    canRefreshFirstPage() {
        let me = this;

        return me.pendingOffset === null && !(me.listSource?.page?.offset > 0) &&
            !(me.getReference('mailbox-rows').view?.scrollTop > 0)
    }

    /**
     * @summary Destroy the pane-owned store with the pane.
     * @param {...*} args Destroy arguments forwarded to `super.destroy`.
     */
    destroy(...args) {
        this.store?.destroy();
        this.store = null;

        super.destroy(...args)
    }

    /**
     * @summary Classify the active snapshot or question read into the pane's honest state.
     * Delegates to {@link AgentOS.util.MailboxSnapshot#classifyPaneState}.
     * @returns {'unobserved'|'denied'|'degraded'|'empty'|'rows'}
     * @protected
     */
    getPaneState() {
        let me = this;

        return MailboxSnapshot.classifyPaneState({
            expired  : me.expired,
            questions: me.questions,
            record   : me.record,
            snapshot : me.snapshot,
            view     : me.view
        })
    }

    /**
     * @summary Classify the question list in view (`open` or `expired`).
     * Delegates to {@link AgentOS.util.MailboxSnapshot#classifyQuestionsState}.
     * @returns {'unobserved'|'degraded'|'empty'|'rows'}
     * @protected
     */
    getQuestionsState() {
        return MailboxSnapshot.classifyQuestionsState(this.listSource, this.view)
    }

    /**
     * @summary Format the honest-state line for the given state.
     * Delegates to {@link AgentOS.util.MailboxSnapshot#formatStateText}.
     * @param {String} state From {@link #getPaneState} or question continuation (`unshown` | `stopped` | `more`).
     * @returns {String}
     * @protected
     */
    getStateText(state) {
        let me = this;

        return MailboxSnapshot.formatStateText({
            now     : me.now,
            record  : me.record,
            snapshot: me.snapshot,
            source  : me.listSource,
            state,
            view    : me.view
        })
    }

    /**
     * @summary Verify that the snapshot's admitted subject matches the drilled-in resident.
     * Delegates to {@link AgentOS.util.MailboxSnapshot#isSnapshotForSubject}.
     * @returns {Boolean}
     * @protected
     */
    isSnapshotForThisSubject() {
        return MailboxSnapshot.isSnapshotForSubject(this.snapshot, this.record)
    }

    /**
     * @summary The answer the list in view renders: the open-questions read, the expired-asks read, or the mirror
     * snapshot.
     * @returns {Object|null}
     */
    get listSource() {
        let me = this;

        return me.view === 'open' ? me.questions : me.view === 'expired' ? me.expired : me.snapshot
    }

    /**
     * @summary Create the pane-owned store, wire grid and detail relays, then render the initial (honest) state.
     * @param {...*} args Construction arguments forwarded to `super.onConstructed`.
     */
    onConstructed(...args) {
        super.onConstructed(...args);

        let me       = this,
            rowsGrid = me.getReference('mailbox-rows');

        me.store = Neo.create(AgentMailboxStore, {sorters: AgentMailboxStore.sortersOf(me.view)});

        // the grid renders what this pane projects: injected store (autoDestroyStore: false on the
        // grid — this pane stays the owner), refresh driven by applySnapshot() per projection
        rowsGrid.store = me.store;

        // the next window is asked for when the operator reaches the loaded end, never before
        rowsGrid.on('scrollEdge', me.onScrollEdge, me);
        me.getReference('mailbox-read-on').set({handler: 'onReadOnClick', handlerScope: me});
        rowsGrid.on({deselect: me.onRowDeselect, select: me.onRowSelect, scope: me});

        // the detail's intents leave through this pane (fire stamps the pane as their source); its host
        // relays them to the owner
        me.getReference('mailbox-detail').on({
            approvePublishRequest: data => me.fire('approvePublishRequest', {...data}),
            dropPublishRequest   : data => me.fire('dropPublishRequest',    {...data}),
            editPublishRequest   : data => me.fire('editPublishRequest',    {...data}),
            markReadRequest      : data => me.fire('markReadRequest',       {...data}),
            openPublishSwitch    : data => me.fire('openPublishSwitch',     {...data}),
            replyRequest         : data => me.fire('replyRequest',          {...data}),
            resolveRequest       : data => me.fire('resolveRequest',        {...data})
        });

        me.applySnapshot()
    }

    /**
     * @summary The operator reads on past the windows the pane's own asks could not show: the next window from the
     * served cursor, and a new run of {@link EMPTY_WINDOWS} asks behind it.
     * @protected
     */
    onReadOnClick() {
        let me   = this,
            page = me.listSource?.page;

        if (page?.hasMore && me.pendingOffset === null) {
            me.emptyWindows  = 0;
            me.pendingOffset = page.offset + page.limit;
            me.fire('pageRequest', {offset: me.pendingOffset, source: me});
            me.applySnapshot()
        }
    }

    /**
     * @summary The selected row was deselected (clicked again): the detail closes.
     * @param {Object} data        Event payload.
     * @param {Object} data.record The deselected store record.
     * @protected
     */
    onRowDeselect({record}) {
        let me = this;

        if (record?.messageId === me.selectedMessageId) {
            me.selectedMessageId = null;
            me.applyDetail()
        }
    }

    /**
     * @summary A row was selected: its detail opens, and the host is asked for the body. A retracted
     * message has none to ask for.
     * @param {Object} data        Event payload.
     * @param {Object} data.record The selected store record.
     * @protected
     */
    onRowSelect({record}) {
        let me = this;

        me.selectedMessageId = record.messageId;
        me.applyDetail();

        record.status === 'retracted' || me.fire('messageOpen', {messageId: record.messageId})
    }

    /**
     * @summary The grid reached the loaded end: ask for the next window, once, gated by
     * `page.hasMore` and {@link #pendingOffset} (one request in flight). Continuation stays
     * deliberate on visible row counts so collapsed threads never trigger an automatic inbox walk.
     * @param {Object} data The grid's `scrollEdge` payload (`{startIndex, endIndex, count}`).
     * @protected
     */
    onScrollEdge(data) {
        let me   = this,
            page = me.listSource?.page;

        if (me.getPaneState() !== 'rows' || !page?.hasMore || me.pendingOffset !== null) {
            return
        }

        me.pendingOffset = page.offset + page.limit;
        me.fire('pageRequest', {offset: me.pendingOffset, source: me})
    }

    /**
     * @summary Is a question list in view (the open questions or the expired asks), rather than all mail?
     * @returns {Boolean}
     */
    get questionsView() {
        return this.view === 'open' || this.view === 'expired'
    }

    /**
     * @summary The plain row the detail renders, from a store record.
     * Delegates to {@link AgentOS.util.MailboxSnapshot#rowOf}.
     * @param {Object} record The store record.
     * @returns {Object}
     * @protected
     */
    rowOf(record) {
        return MailboxSnapshot.rowOf(record)
    }
}

export default Neo.setupClass(MailboxPane);
