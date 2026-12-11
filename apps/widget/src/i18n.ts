const en = {
  open: 'Open chat',
  close: 'Close chat',
  unread: 'unread',
  online: 'Online · we usually reply in a few minutes',
  offline: "We're away right now · we'll reply by email",
  placeholder: 'Type your message…',
  send: 'Send message',
  bot: 'AI assistant',
  agent: 'Support',
  leaveEmail: 'Leave your email so we can follow up',
  editEmail: "We'll follow up at",
  name: 'Name (optional)',
  email: 'Email',
  save: 'Save',
  emailFirst: 'Please leave your email so we can get back to you.',
  invalidEmail: 'Please enter a valid email address.',
  sending: 'Sending…',
  failed: "Couldn't send your message.",
  retry: 'Retry',
  attachment: 'Attachment',
};

export type Strings = typeof en;

const zh: Strings = {
  open: '打开聊天',
  close: '关闭聊天',
  unread: '条未读',
  online: '在线 · 通常几分钟内回复',
  offline: '我们暂时不在线 · 将通过邮件回复您',
  placeholder: '输入消息…',
  send: '发送消息',
  bot: 'AI 助手',
  agent: '客服',
  leaveEmail: '留下邮箱，方便我们跟进',
  editEmail: '我们将回复至',
  name: '姓名（可选）',
  email: '邮箱',
  save: '保存',
  emailFirst: '请先留下您的邮箱，以便我们回复您。',
  invalidEmail: '请输入有效的邮箱地址。',
  sending: '发送中…',
  failed: '消息发送失败。',
  retry: '重试',
  attachment: '附件',
};

export const isZh = (): boolean => /^zh/i.test((typeof navigator !== 'undefined' && navigator.language) || '');
export const strings = (): Strings => (isZh() ? zh : en);
