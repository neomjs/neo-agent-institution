import Button                    from '../../../../../node_modules/neo.mjs/src/button/Base.mjs';
import Component                 from '../../../../../node_modules/neo.mjs/src/component/Base.mjs';
import Container                 from '../../../../../node_modules/neo.mjs/src/container/Base.mjs';
import ConversationComposer      from './Composer.mjs';
import ConversationController    from './Controller.mjs';
import ConversationMessageView   from './MessageView.mjs';
import ConversationStateProvider from './StateProvider.mjs';
import MessageList               from '../../../../../node_modules/neo.mjs/src/chat/MessageList.mjs';

/**
 * @summary Cockpit dock pane displaying what the selected seated agent says and does in real time.
 *
 * Composes {@link Neo.chat.MessageList} bound to the single {@link Neo.chat.store.Messages} store
 * hosted on {@link AgentOS.view.fleet.conversation.StateProvider}, extending {@link Neo.chat.MessageView}
 * purely via `partModules` (`plan` and `interrupt`) without forking the Engine chat list.
 * Follows the cockpit's selected agent, opens with recent transcript history, tails live stream
 * events with automatic cursor reconnects, prepends older history pages on `reachStart`, and
 * presents clear, actionable states for non-ACP, stopped, idle, and unavailable seats.
 *
 * @class AgentOS.view.fleet.conversation.Container
 * @extends Neo.container.Base
 */
class ConversationContainer extends Container {
    static config = {
        /**
         * @member {String} className='AgentOS.view.fleet.conversation.Container'
         * @protected
         */
        className: 'AgentOS.view.fleet.conversation.Container',
        /**
         * @member {String} ntype='fm-seat-conversation'
         * @protected
         */
        ntype: 'fm-seat-conversation',
        /**
         * @member {String[]} baseCls=['fm-conversation-pane','fm-pane']
         */
        baseCls: ['fm-conversation-pane', 'fm-pane'],
        /**
         * Optional injectable Fleet bridge override for isolated unit/component mounts.
         * Production leaves this `null` and resolves `AgentOS.fleet.registryBridge` fresh per call.
         * @member {Object|null} bridgeOverride=null
         */
        bridgeOverride: null,
        /**
         * @member {AgentOS.view.fleet.conversation.Controller} controller=ConversationController
         * @reactive
         */
        controller: ConversationController,
        /**
         * @member {Object} layout={align:'stretch',ntype:'vbox'}
         * @reactive
         */
        layout: {align: 'stretch', ntype: 'vbox'},
        /**
         * Page size requested from `readTranscript` for initial load and `reachStart` history pages.
         * @member {Number} pageLimit=100
         */
        pageLimit: 100,
        /**
         * Fast poll interval (ms) for `listPermissionRequests` while a turn is running or asking.
         * @member {Number} permissionPollFastMs=400
         */
        permissionPollFastMs: 400,
        /**
         * Calm safety poll interval (ms) for `listPermissionRequests` while an ACP seat is idle.
         * @member {Number} permissionPollIdleMs=2500
         */
        permissionPollIdleMs: 2500,
        /**
         * Delay (ms) before reopening the live stream after a backpressure `gap` frame.
         * @member {Number} reconnectDelayMs=150
         */
        reconnectDelayMs: 150,
        /**
         * Initial backoff delay (ms) before reopening a dropped live stream.
         * @member {Number} reconnectFloorMs=2000
         */
        reconnectFloorMs: 2000,
        /**
         * Upper bound (ms) for exponential live-stream reconnect backoff.
         * @member {Number} reconnectMaxBackoffMs=30000
         */
        reconnectMaxBackoffMs: 30000,
        /**
         * Selected resident record (`AgentOS.model.FleetAgent` or compatible field bag), written by
         * the cockpit selection seam. `null` renders the honest no-selection state.
         * @member {Object|null} record_=null
         * @reactive
         */
        record_: null,
        /**
         * @member {AgentOS.view.fleet.conversation.StateProvider} stateProvider=ConversationStateProvider
         * @reactive
         */
        stateProvider: ConversationStateProvider,
        /**
         * @member {Object} _vdom={role:'region','aria-label':'Agent conversation',cn:[]}
         */
        _vdom: {
            'aria-label': 'Agent conversation',
            role        : 'region',
            cn          : []
        },
        /**
         * @member {Object[]} items
         * @reactive
         */
        items: [{
            module   : Container,
            cls      : ['fm-pane-head', 'fm-conversation-head'],
            flex     : 'none',
            layout   : {align: 'center', ntype: 'hbox', wrap: 'wrap'},
            reference: 'conversation-head',
            items    : [{
                module   : Component,
                bind     : {text: data => data.headerTitle},
                cls      : ['fm-pane-title', 'fm-conversation-title'],
                reference: 'conversation-title',
                tag      : 'h2'
            }, {
                module   : Component,
                bind     : {
                    cls : data => [
                        'fm-conversation-badge',
                        `is-${data.viewState}`,
                        `is-live-${data.liveStatus}`,
                        ...(data.isStopped
                            ? [data.stoppedEndedByItself ? 'is-ended-by-itself' : 'is-stopped']
                            : [
                                ...(data.pendingPermissionCount > 0 ? ['is-asking'] : []),
                                ...(data.needsLogin ? ['is-login'] : []),
                                ...(data.queuedCount > 0 ? ['is-queued'] : [])
                            ])
                    ],
                    text: data => data.headerBadgeLabel
                },
                cls      : ['fm-conversation-badge'],
                reference: 'conversation-badge',
                role     : 'status',
                tag      : 'span',
                vdom     : {'aria-live': 'polite'}
            }, {
                module   : Component,
                bind     : {text: data => data.headerSubtitle},
                cls      : ['fm-pane-meta', 'fm-conversation-subtitle'],
                reference: 'conversation-subtitle'
            }]
        }, {
            module   : Container,
            bind     : {
                cls   : data => ['fm-conversation-stopped-bar', data.stoppedEndedByItself ? 'is-ended-by-itself' : 'is-stopped'],
                hidden: data => !data.showStoppedBar
            },
            cls      : ['fm-conversation-stopped-bar'],
            flex     : 'none',
            hidden   : true,
            layout   : {align: 'stretch', ntype: 'vbox'},
            reference: 'stopped-bar',
            role     : 'region',
            vdom     : {'aria-label': 'Stopped agent status'},
            items    : [{
                module   : Container,
                cls      : ['fm-conversation-stopped-row'],
                flex     : 'none',
                layout   : {align: 'center', ntype: 'hbox', wrap: 'wrap'},
                reference: 'stopped-row',
                items    : [{
                    module   : Container,
                    cls      : ['fm-conversation-stopped-info'],
                    flex     : 1,
                    layout   : {align: 'center', ntype: 'hbox', wrap: 'wrap'},
                    reference: 'stopped-info',
                    role     : 'status',
                    vdom     : {
                        'aria-atomic': 'true',
                        'aria-live'  : 'polite'
                    },
                    items    : [{
                        module   : Component,
                        bind     : {
                            cls : data => ['fm-conversation-stopped-badge', data.stoppedEndedByItself ? 'is-ended-by-itself' : 'is-stopped'],
                            text: data => data.stoppedBadgeLabel
                        },
                        cls      : ['fm-conversation-stopped-badge'],
                        flex     : 'none',
                        reference: 'stopped-badge',
                        tag      : 'span'
                    }, {
                        module   : Component,
                        bind     : {text: data => data.stoppedSummaryText},
                        cls      : ['fm-conversation-stopped-summary'],
                        reference: 'stopped-summary',
                        tag      : 'span'
                    }]
                }, {
                    module   : Button,
                    bind     : {
                        ariaLabel: data => data.startButtonAriaLabel,
                        disabled : data => Boolean(data.startDisabled || data.starting),
                        text     : data => data.startButtonText
                    },
                    cls      : ['fm-conversation-stopped-start'],
                    flex     : 'none',
                    handler  : 'onStartClick',
                    reference: 'stopped-start-button',
                    text     : 'Start',
                    ui       : 'primary'
                }]
            }, {
                module   : Component,
                bind     : {
                    hidden: data => !data.showStartError,
                    text  : data => data.startError ?? ''
                },
                cls      : ['fm-conversation-stopped-error'],
                flex     : 'none',
                hidden   : true,
                reference: 'stopped-start-error',
                role     : 'alert',
                tag      : 'p'
            }]
        }, {
            module   : Component,
            bind     : {hidden: data => !data.showOlderIndicator},
            cls      : ['fm-conversation-older-bar'],
            flex     : 'none',
            hidden   : true,
            reference: 'older-indicator',
            role     : 'status',
            text     : 'Loading earlier turns…',
            vdom     : {'aria-live': 'polite'}
        }, {
            module   : Button,
            bind     : {hidden: data => !data.showLoadOlderBtn},
            cls      : ['fm-conversation-older-btn'],
            flex     : 'none',
            handler  : 'onReachStart',
            hidden   : true,
            reference: 'load-older-button',
            text     : 'Load earlier entries',
            ui       : 'secondary'
        }, {
            module   : Container,
            bind     : {
                cls   : data => [
                    'fm-conversation-state',
                    `is-state-${data.viewState}`,
                    ...(data.viewState === 'stopped' && data.stoppedEndedByItself ? ['is-ended-by-itself'] : [])
                ],
                hidden: data => data.isActive
            },
            cls      : ['fm-conversation-state'],
            flex     : 1,
            layout   : {align: 'stretch', ntype: 'vbox'},
            reference: 'conversation-state',
            role     : 'region',
            vdom     : {
                'aria-label': 'Conversation status',
                'aria-live' : 'polite',
                tabIndex    : 0
            },
            items    : [{
                module   : Container,
                cls      : ['fm-conversation-state-card'],
                flex     : 'none',
                layout   : {align: 'stretch', ntype: 'vbox'},
                items    : [{
                    module   : Component,
                    bind     : {text: data => data.statusBadge},
                    cls      : ['fm-conversation-state-kicker'],
                    reference: 'state-kicker',
                    tag      : 'span'
                }, {
                    module   : Component,
                    bind     : {text: data => data.statusHeadline},
                    cls      : ['fm-conversation-state-headline'],
                    reference: 'state-headline',
                    tag      : 'h3'
                }, {
                    module   : Component,
                    bind     : {text: data => data.statusDetail},
                    cls      : ['fm-conversation-state-detail'],
                    reference: 'state-detail',
                    tag      : 'p'
                }, {
                    module   : Component,
                    bind     : {text: data => data.statusNextStep},
                    cls      : ['fm-conversation-state-next'],
                    reference: 'state-next',
                    tag      : 'p'
                }, {
                    module   : Button,
                    bind     : {hidden: data => data.viewState !== 'error'},
                    cls      : ['fm-conversation-state-retry'],
                    flex     : 'none',
                    handler  : 'onRetryClick',
                    hidden   : true,
                    reference: 'state-retry-button',
                    text     : 'Try again',
                    ui       : 'primary'
                }]
            }]
        }, {
            module    : MessageList,
            bind      : {
                hidden: data => data.showEmptyState,
                store : 'stores.messages'
            },
            cls       : ['fm-conversation-messages'],
            flex      : 1,
            hidden    : true,
            itemConfig: {
                module         : ConversationMessageView,
                showCopyAction : true,
                showRetryAction: false
            },
            listeners : {reachStart: 'onReachStart'},
            reference : 'message-list'
        }, {
            module   : Container,
            bind     : {
                cls   : data => ['fm-conversation-composer-status', `is-kind-${data.composerStatusKind}`],
                hidden: data => !data.showComposerStatus
            },
            cls      : ['fm-conversation-composer-status'],
            flex     : 'none',
            hidden   : true,
            layout   : {align: 'center', ntype: 'hbox', wrap: 'wrap'},
            reference: 'composer-status',
            role     : 'status',
            vdom     : {'aria-live': 'polite'},
            items    : [{
                module   : Component,
                bind     : {text: data => data.composerStatusText},
                cls      : ['fm-conversation-composer-status-text'],
                flex     : 1,
                reference: 'composer-status-text',
                tag      : 'span'
            }, {
                module   : Button,
                bind     : {hidden: data => !data.showJumpToQuestion},
                cls      : ['fm-conversation-jump-question'],
                flex     : 'none',
                handler  : 'onJumpToQuestionClick',
                hidden   : true,
                reference: 'jump-to-question-button',
                text     : 'View question',
                ui       : 'secondary'
            }]
        }, {
            module   : ConversationComposer,
            bind     : {
                canSubmit      : data => data.canSubmitComposer,
                hidden         : data => !data.showComposer,
                placeholderHint: data => data.composerPlaceholder,
                queuedCount    : data => data.queuedCount,
                running        : data => data.turnRunning,
                stopping       : data => data.cancellingTurn
            },
            flex     : 'none',
            hidden   : true,
            listeners: {
                blockedSubmit: 'onComposerBlockedSubmit',
                draftChange  : 'onComposerDraftChange',
                send         : 'onComposerSend',
                stop         : 'onComposerStop'
            },
            reference: 'composer'
        }]
    }

    /**
     * @summary Loads the newly selected seat when {@link #record_} changes after construction.
     * @param {Object|null} value
     * @param {Object|null} oldValue
     * @protected
     */
    afterSetRecord(value, oldValue) {
        if (oldValue !== undefined && this.isConstructed) {
            this.getController()?.loadSeat(value ?? null)
        }
    }

    /**
     * @summary Notifies the controller that the currently selected roster record mutated in place.
     */
    onSelectedRecordUpdate() {
        this.getController()?.onSelectedRecordUpdate()
    }
}

export default Neo.setupClass(ConversationContainer);
