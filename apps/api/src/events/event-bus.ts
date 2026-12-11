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

@Injectable()
export class EventBus {
  private readonly emitter = new EventEmitter();

  constructor() {
    this.emitter.setMaxListeners(0);
  }

  emit(e: HelpdeskEvent) {
    this.emitter.emit('event', e);
  }

  subscribe(fn: (e: HelpdeskEvent) => void): () => void {
    this.emitter.on('event', fn);
    return () => this.emitter.off('event', fn);
  }
}
