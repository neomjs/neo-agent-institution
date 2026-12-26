import BrainHealthRead     from '../../../util/BrainHealthRead.mjs';
import FleetActivityEvents from '../../../store/FleetActivityEvents.mjs';
import FleetAdmission      from '../../../util/FleetAdmission.mjs';
import HarnessGenerations  from '../../../util/HarnessGenerations.mjs';
import Provider            from '../../../../../node_modules/neo.mjs/src/state/Provider.mjs';
import SpineBanner         from '../../../util/SpineBanner.mjs';
import ViewerWakeFeed      from '../../../store/ViewerWakeFeed.mjs';

/**
 * @summary One banner-verdict derivation for the two formulas that render it (`spineBanner` and
 * `instanceState`) — shared so the dot can never disagree with the sentence beside it.
 * @param {Object} data The provider's hierarchical data proxy.
 * @returns {{hidden: Boolean, kind: String, text: String}}
 */
const deriveBannerVerdict = data => SpineBanner.deriveSpineBanner({
    daemon   : {state: data.daemonState,        reason: data.daemonDegradedReason, cause: data.daemonCause},
    grid     : {state: data.gridAdapterState,   reason: data.gridDegradedReason, connection: data.gridConnection, startGate: data.fleetStartGate},
    outage   : data.planeOutageNote,
    plane    : {cause: data.planeCause},
    stream   : {state: data.streamAdapterState, reason: data.streamDegradedReason, connection: data.streamConnection, guidance: data.activityGuidance},
    // a blank fact (no phase) is no shell story
    transport: data.shellTransport.phase ? data.shellTransport : null
});

/**
 * @summary The cockpit's state scope — every truth more than one surface reads lives here, so the
 * surfaces BIND instead of being synced: shared render state is provider data; per-pane snapshots
 * stay controller state.
 *
 * The provider hosts three kinds of truth:
 * - **stores** — the activity feed (it starts EMPTY: the fleet's answers fill it, nothing is
 *   seeded) and the bounded viewer-wake feed; panes bind instances via `bind: {store: 'stores.…'}`
 *   — the provider is the sharing scope, never a store singleton. The roster store and its
 *   surface's truths live one level up, on the Viewport provider, so Home reads the same roster.
 * - **data** — the selection pair, the activity surface's adapter state with its RETAINED degrade
 *   reason, the Brain daemon verdict + shell transport fact, the viewer-wake truths and the
 *   activity counts.
 * - **formulas** — `spineBanner` (the one banner verdict; the banner and the reconnect
 *   affordance bind it), `instanceState` (the chrome dot's mirror of the same verdict, written
 *   to the VIEWPORT-owned key through setData's closest-owner walk) and `daemonFault` (the grid
 *   header's fold). Reactivity is PULL-based,
 *   source-exact: `Provider.onConstructed` performs the initial formula run; during that run
 *   each formula pulls its dependencies through the hierarchical data proxy, the Effect
 *   subscribes to those Configs (child and parent alike), and later dependency changes schedule
 *   re-runs automatically. One engine behavior shapes the data block: `setData` drills object
 *   values into LEAF paths, so every derived truth also carries a leaf-complete DATA default —
 *   the declaration that makes each leaf a trackable config for the slot binds. The components
 *   stay presentation-thin; no imperative sync path exists.
 *
 * @class AgentOS.view.fleet.cockpit.StateProvider
 * @extends Neo.state.Provider
 */
class StateProvider extends Provider {
    static config = {
        /**
         * @member {String} className='AgentOS.view.fleet.cockpit.StateProvider'
         * @protected
         */
        className: 'AgentOS.view.fleet.cockpit.StateProvider',
        /**
         * @member {Object} data
         */
        data: {
            /** @member {Object} stageLaunch One addressed optional-sibling outcome. */
            stageLaunch: {recordId: null, state: null, message: null},
            /**
             * Live activity fold counts for the stream header, written by the activity read.
             * @member {Object[]} activityCounts=[]
             */
            activityCounts: [],
            /**
             * The Activity feed's A2A population: the viewer's own `mailbox` (the ordinary feed, and the roster's
             * lane source), or an explicit observer read, `involves-me` or `all` ({@link AgentOS.util.ActivityObserver}).
             * Session view state, never persisted; the stream's head chips ask the controller to switch it.
             * @member {'mailbox'|'involves-me'|'all'} activityMode='mailbox'
             */
            activityMode: 'mailbox',
            /**
             * What the observer read answered: `state` `admitted` or `unavailable` (`null` in the mailbox mode and
             * before an answer), the effective sharing `policy`, whether the requested breadth was `clamped`, and an
             * unavailable read's safe `reason`. Leaf-complete, because `setData` drills objects into leaf paths.
             * @member {Object} activityObservation={clamped:false,policy:null,reason:null,state:null}
             */
            activityObservation: {clamped: false, policy: null, reason: null, state: null},
            /**
             * The lifecycle owner's cause code while the Brain is not running (`organism-beside-plane`,
             * `plane-refused` or the kind the shell's plane probe told apart — `plane-unreachable`,
             * `plane-credential-refused`, `plane-not-a-plane`, `plane-identity-changed` —, `boot-not-ready`, …),
             * beside the readable reason below: the banner branches on the code, never on its wording.
             * @member {String|null} daemonCause=null
             */
            daemonCause: null,
            /**
             * The retained diagnosis for the DAEMON surface — the "why" the banner names instead
             * of generic copy. Written only by the brain-health apply, from the lifecycle owner's
             * own cause.
             * @member {String|null} daemonDegradedReason=null
             */
            daemonDegradedReason: null,
            /**
             * Brain daemon health — `'running'|'degraded'|'stopped'`, or `null` = never asked.
             * The silence is deliberate: defaulting to `'running'` would assert health on the
             * strength of never having asked.
             * @member {String|null} daemonState=null
             */
            daemonState: null,
            /* The ROSTER surface's truths (`gridAdapterState`, `gridConnection`,
               `gridDegradedReason`) are the Viewport provider's: a re-declaration here would shadow
               that owner, and setData's closest-owner walk reaches it on its own. */
            /**
             * Managed harness family generation state from the latest admitted roster snapshot
             * (`{entries, state: 'cold' | 'live' | 'unsupported'}`). Leaf-complete so StateProvider
             * drills and updates both leaves cleanly across profile retirements and older Brains.
             * @member {Object} harnessGenerations
             */
            harnessGenerations: HarnessGenerations.blankEnvelope(),
            /**
             * The cockpit's projected perspective list — the declared duties, then every capture,
             * and the latest verdicts — written by the cockpit's `publishPerspectives`; the
             * perspectives drawer binds to it. Which row is live is the engine's own leaf
             * (`dock.perspective.active`, seeded by the Workspace), not this list. Empty `items`
             * means "not projected yet", never "no layouts"; `applyNote` names a standing refused
             * switch and `captureNote` the latest capture verdict, each one sentence (string leaves —
             * nested objects drill into leaf paths here).
             * @member {Object} perspectives={applyNote:null,captureNote:null,items:[]}
             */
            perspectives: {applyNote: null, captureNote: null, items: []},
            /**
             * The shell's answer, while the shell runs, on whether the plane still admits the PAT it
             * launched with (`plane-credential-refused`, `plane-identity-changed`), or `null`. Asked
             * once per failed roster-read episode and cleared by a read that answers
             * ({@link AgentOS.util.PlaneCredentialCheck}); the banner speaks it with Connect.
             * @member {String|null} planeCause=null
             */
            planeCause: null,
            /**
             * Last recovered short plane outage (`<= 60 s`) between cockpit reads (`{reason, recoveredAt, startedAt}`),
             * leaf-complete so `setData` drills each field cleanly.
             * @member {Object} planeOutageNote={reason:null,recoveredAt:null,startedAt:null}
             */
            planeOutageNote: {reason: null, recoveredAt: null, startedAt: null},
            /**
             * The presence-capability envelope riding every admitted roster snapshot — the grid's
             * chip names a degraded producer and clears on recovery; all-`null` leaves claim nothing.
             * Leaf-complete, written whole by {@link AgentOS.util.FleetAdmission#presenceCapabilityOf}.
             * @member {Object} presenceCapability
             */
            presenceCapability: FleetAdmission.presenceCapabilityOf(null),
            /**
             * The cockpit's ONE selection truth: the durable registry key for record-keyed
             * consumers, the canonical `@github` mailbox identity for identity-keyed ones.
             * `selectedAgentIdentity` stays null for a resident without verifiable identity
             * authority — an honest "cannot address", never derived from the registry key.
             * @member {String|null} selectedAgentId=null
             */
            selectedAgentId: null,
            /**
             * @member {String|null} selectedAgentIdentity=null
             */
            selectedAgentIdentity: null,
            /**
             * The shell's transport-boot fact for the banner's cold-case guidance; all-`null` leaves
             * where no shell fact exists (the plain browser, or an unreachable shell — which has
             * no standing to keep asserting one). Leaf-complete, written whole by
             * {@link AgentOS.util.BrainHealthRead#transportOf}, so no key of the previous fact survives.
             * @member {Object} shellTransport
             */
            shellTransport: BrainHealthRead.blankTransport(),
            /**
             * The ACTIVITY surface's adapter state: cold, live, partial (usable events with a failed
             * sibling source), or stale retained data after a read failure.
             * @member {String} streamAdapterState='cold'
             */
            streamAdapterState: 'cold',
            /**
             * Activity read observation; success/absence clears only this surface's fields.
             * @member {Object} streamConnection={state:null,reason:null}
             */
            streamConnection: {state: null, reason: null},
            /**
             * The ACTIVITY surface's retained degrade reason. Per-surface, not shared: one field
             * for two independently-answering surfaces cannot know whose cause it holds.
             * @member {String|null} streamDegradedReason=null
             */
            streamDegradedReason: null,
            /**
             * Whether the ACTIVITY feed's mailbox answered an older page with no rows: every row it
             * holds is then in the store, and the stream stops asking.
             * @member {Boolean} streamHistoryExhausted=false
             */
            streamHistoryExhausted: false,
            /**
             * The per-viewer wake-push truths, stamped from the stream consumer's OWN
             * observations: `stream` carries the consumer's liveness vocabulary verbatim;
             * `catchUp` keeps failed ≠ empty ≠ fresh as three states, `state: null` being the
             * honest absence of any observation.
             * @member {Object} viewerWake
             */
            viewerWake: {
                armed  : null,
                stream : {alive: 'unknown', reason: 'wake stream not started', capturedAt: null},
                catchUp: {state: null, at: null, pending: null},
                signals: []
            },
            /* ── leaf-complete DEFAULTS for the formula-owned truths ──
               `setData` drills object values into leaf paths, so each derived object declares
               its full leaf shape here — that declaration is what makes every leaf a trackable
               config for the slot binds. The VALUES are formula-owned below. A truth the
               Viewport provider already declares (`instanceState`) is deliberately NOT
               re-declared — a child redeclaration would SHADOW the parent authority, and the
               formula's setData reaches the closest existing owner on its own. */
            /**
             * Formula-owned — the header's aggregate daemon-fault fold; the SAME fault set the
             * banner ranks, plumbed as a boolean. The grid derives nothing about daemons itself.
             * @member {Boolean} daemonFault=false
             */
            daemonFault: false,
            /**
             * Formula-owned — the one banner verdict; the banner and the reconnect affordance
             * bind its LEAVES (`setData` drills object values into leaf paths — an object-valued
             * key never becomes one trackable config, so consumers bind `data.spineBanner.text`
             * etc. and every leaf is declared here). `text` is the pill's status word; `lead` the one
             * sentence shown beside it; `title` adds the retained cause, `ariaLabel` its screen-reader
             * mirror; `action` names what the affordance does (`'connect-plane'`, `'dismiss-outage'`,
             * `'retry-plane'`, `'recheck'`, or `null` for the reconnect).
             * @member {Object} spineBanner
             */
            spineBanner: {action: null, ariaLabel: '', hidden: false, kind: 'cold', lead: '', text: '', title: ''}
        },
        /**
         * The derivations, as REAL formulas — pull-based: the initial run at `onConstructed`
         * pulls each formula's dependencies through the hierarchical data proxy, the Effect
         * subscribes to those Configs, and dependency changes schedule re-runs automatically.
         * `deriveBannerVerdict` (module helper) is shared so the dot mirror can never disagree
         * with the sentence beside it.
         * @member {Object} formulas
         */
        formulas: {
            /**
             * The header's aggregate daemon-fault fold.
             * @param {Object} data
             * @returns {Boolean}
             */
            daemonFault: data => SpineBanner.DAEMON_FAULT_STATES.includes(data.daemonState),
            /**
             * The chrome switcher's dot — live→ok · degraded→limited · cold→off. Writes the
             * VIEWPORT-owned key (setData's closest-owner walk; no local twin is declared).
             * @param {Object} data
             * @returns {String}
             */
            instanceState: data => {
                const verdict = deriveBannerVerdict(data);

                return (verdict.hidden || verdict.kind === 'live') ? 'ok' : (verdict.kind === 'degraded' ? 'limited' : 'off')
            },
            /**
             * The one banner verdict `{hidden, kind, text}`.
             * @param {Object} data
             * @returns {Object}
             */
            spineBanner: data => deriveBannerVerdict(data)
        },
        /**
         * @member {Object} stores
         */
        stores: {
            fleetActivityEvents: {
                module: FleetActivityEvents
            },
            viewerWakeFeed: {
                module: ViewerWakeFeed
            }
        }
    }

    /**
     * Buffers leaf writes aimed at Viewport-owned keys while the cockpit is detached across a
     * main-window reload (`component.retention` set), preventing permanent local shadow keys.
     * @member {Map<String, *>} #pendingParentData=new Map()
     * @private
     */
    #pendingParentData = new Map()

    /**
     * @summary Prevents writes to Viewport-owned keys from creating permanent local shadows while
     * the owning cockpit is detached across a main-window reload (`component.retention` set).
     * Non-formula writes flush onto the new Viewport provider in {@link #rebindHierarchy}.
     * @param {Object|String}      key                   Property path or key-value map to write
     * @param {*}                  value                 Value to assign when `key` is a string path
     * @param {Neo.state.Provider} [originStateProvider] Originating provider for hierarchical lookup
     * @protected
     */
    internalSetData(key, value, originStateProvider) {
        let me = this;

        if (Neo.isString(key) && me.isDetachedParentKey(key)) {
            if (Neo.typeOf(value) === 'Object' && Object.keys(value).length > 0) {
                Object.entries(value).forEach(([nestedKey, nestedValue]) => {
                    me.internalSetData(`${key}.${nestedKey}`, nestedValue, originStateProvider)
                })
            } else if (!me.formulas || !Object.hasOwn(me.formulas, key)) {
                me.#pendingParentData.set(key, value)
            }

            return
        }

        super.internalSetData(key, value, originStateProvider)
    }

    /**
     * @summary Returns true when `key` targets a parent-owned data path while the cockpit is
     * detached during a main-window reload (no parent provider yet, retention active).
     * @param {String} key Data path being written
     * @returns {Boolean}
     * @protected
     */
    isDetachedParentKey(key) {
        let me = this;

        if (!me.component?.retention || me.getParent()) {
            return false
        }

        let root = key.split('.')[0];

        return !me.getDataConfig(key) && !me.getDataConfig(root) && root !== 'dock'
    }

    /**
     * @summary Re-evaluates formulas and component bindings after the owning cockpit moves under a
     * new parent provider on main-window reload, flushing any buffered parent-key writes and
     * dropping subscriptions to the departed Viewport's destroyed provider and stores.
     * @param {Neo.component.Base[]} [roots=[]] Live root components (cockpit and materialized panes) to walk.
     */
    rebindHierarchy(roots=[]) {
        let me      = this,
            queue   = [...roots],
            visited = new Set(),
            component;

        if (me.#pendingParentData.size > 0 && me.getParent()) {
            let pending = Object.fromEntries(me.#pendingParentData);

            me.#pendingParentData.clear();
            me.setData(pending)
        } else {
            me.#pendingParentData.clear()
        }

        me.formulas && me.afterSetFormulas(me.formulas);

        while (queue.length > 0) {
            component = queue.shift();

            if (!component || component.isDestroyed || visited.has(component)) {
                continue
            }

            visited.add(component);

            if (component.bind && component.getStateProvider?.() === me) {
                me.createBindings(component)
            }

            if (Array.isArray(component.items)) {
                component.items.forEach(item => {
                    item instanceof Neo.core.Base && queue.push(item)
                })
            }
        }
    }

    /**
     * @summary Resolves an optional store across a state-provider chain without calling
     * `Provider#getStore` on absent keys (which logs `console.error` for missing required stores).
     * Prefers `Provider#hasStore` when available, walks parent `stores` maps on older Engine builds,
     * and falls back to `getStore` only for minimal test stubs lacking both `stores` and `getParent`.
     * @param {Neo.state.Provider|Object|null|undefined} provider
     * @param {String} name
     * @returns {Neo.data.Store|null}
     */
    static resolveOptionalStore(provider, name) {
        if (!provider) {
            return null
        }

        if (typeof provider.hasStore === 'function') {
            return provider.hasStore(name) ? provider.getStore(name) ?? null : null
        }

        if (provider.stores || typeof provider.getParent === 'function') {
            for (let current = provider; current; current = current.getParent?.()) {
                if (current.stores && Object.hasOwn(current.stores, name)) {
                    return current.stores[name] ?? null
                }
            }

            return null
        }

        try {
            return provider.getStore?.(name) ?? null
        } catch {
            return null
        }
    }
}

export default Neo.setupClass(StateProvider);
