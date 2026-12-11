import { Injectable } from '@nestjs/common';
import { EventEmitter } from 'node:events';

/**
 * In-process event bus feeding the SSE streams (agent console and widget).
 * Events are hints to refetch, never the source of truth, so a missed event
 * only delays an update until the next one or a manual refresh.
 */
export interface HelpdeskEvent {
  type:
    | 'conversation.created'
    | 'conversation.updated'
    | 'message.created'
    | 'message.updated'
    | 'ai.draft_ready'
    | 'conversation.status_changed'
    | 'ai.handoff'
    | 'note.mentioned'
    | 'conversation.sla_breached'
    | 'conversation.assigned'
    | 'notification.created';
  storeId: string;
  conversationId: string;
  messageId?: string;
  /** Whether the widget visitor may see it (customer-visible messages only). */
  public?: boolean;
  data?: Record<string, unknown>;
}

/**
 * Two kinds of listeners:
 * - `subscribe`: side effects (notifications, webhooks, SLA, CSAT). They see
 *   only events raised in this process, so each runs once across a cluster.
 * - `subscribeLive`: live streams (agent console, widget). With the event
 *   relay on, they also see events raised by other instances.
 */
@Injectable()
export class EventBus {
  private readonly emitter = new EventEmitter();
  /** Set by the relay: forwards locally raised events to other instances. */
  private sink: ((e: HelpdeskEvent) => void) | null = null;
  private closing = false;

  constructor() {
    this.emitter.setMaxListeners(0);
  }

  emit(e: HelpdeskEvent) {
    this.emitter.emit('event', e);
    this.emitter.emit('live', e);
    this.sink?.(e);
  }

  /** An event another instance raised: live streams only. */
  emitRemote(e: HelpdeskEvent) {
    this.emitter.emit('live', e);
  }

  setRelay(sink: ((e: HelpdeskEvent) => void) | null) {
    this.sink = sink;
  }

  subscribe(fn: (e: HelpdeskEvent) => void): () => void {
    this.emitter.on('event', fn);
    return () => this.emitter.off('event', fn);
  }

  subscribeLive(fn: (e: HelpdeskEvent) => void): () => void {
    this.emitter.on('live', fn);
    return () => this.emitter.off('live', fn);
  }

  /** Live streams end on shutdown so the server can close (clients reconnect elsewhere). */
  onShutdown(fn: () => void): () => void {
    if (this.closing) {
      fn();
      return () => {};
    }
    this.emitter.on('shutdown', fn);
    return () => this.emitter.off('shutdown', fn);
  }

  closeStreams() {
    this.closing = true;
    this.emitter.emit('shutdown');
  }
}
