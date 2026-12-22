// Runs in the WhatsApp Web page (MAIN world) after wa-js. Talks to content.js through window.postMessage.
// Only this file touches window.WPP.
(() => {
  const CS = 'copiloto-cs';
  const PAGE = 'copiloto-page';
  const post = (msg) => window.postMessage({ source: PAGE, ...msg }, location.origin);

  const idOf = (v) => (typeof v === 'string' ? v : v?._serialized || '');

  function senderName(m) {
    if (m.fromMe || m.id?.fromMe) return 'Eu';
    const contact = m.senderObj || m.sender;
    return (
      contact?.pushname || contact?.formattedName || contact?.name || m.notifyName || idOf(m.author || m.from).split('@')[0]
    );
  }

  function serializeMsg(m) {
    return {
      id: idOf(m.id),
      chatId: idOf(m.id?.remote || m.from || m.to),
      fromMe: Boolean(m.id?.fromMe ?? m.fromMe),
      sender: senderName(m),
      t: m.t,
      type: m.type,
      body: m.type === 'chat' ? m.body || '' : '',
      caption: m.caption || '',
      duration: m.duration ? Number(m.duration) : undefined,
    };
  }

  function serializeChat(c) {
    return {
      id: idOf(c.id),
      name: c.formattedTitle || c.name || c.contact?.formattedName || idOf(c.id).split('@')[0],
      unread: c.unreadCount || 0,
      isGroup: Boolean(c.isGroup),
      t: c.t || 0,
    };
  }

  function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  }

  const methods = {
    async status() {
      return { ready: Boolean(window.WPP?.isFullReady) };
    },
    async listChats({ limit = 30, unreadOnly = false, query = '' } = {}) {
      const chats = await WPP.chat.list({ onlyWithUnreadMessage: Boolean(unreadOnly) });
      const q = String(query || '').toLowerCase();
      return chats
        .map(serializeChat)
        .filter((c) => !q || c.name.toLowerCase().includes(q) || c.id.includes(q))
        .sort((a, b) => b.t - a.t)
        .slice(0, Math.max(1, Math.min(200, limit)));
    },
    async getActiveChat() {
      const c = WPP.chat.getActiveChat();
      return c ? serializeChat(c) : null;
    },
    async getMessages({ chatId, limit = 40 }) {
      if (!chatId) throw new Error('chatId obrigatório');
      const count = Math.max(1, Math.min(500, limit));
      const msgs = await WPP.chat.getMessages(chatId, { count });
      return msgs.map(serializeMsg).filter((m) => m.type !== 'e2e_notification' && m.type !== 'notification_template');
    },
    // The chat DOM marks each row with data-id = the short message key (id.id), not the full id.
    // Returns { key: fullId } for the keys that are voice notes or audio, and null for the rest.
    async voiceIds({ keys = [] }) {
      const wanted = new Set(keys.slice(0, 500).map(String));
      const out = Object.fromEntries([...wanted].map((k) => [k, null]));
      for (const m of WPP.whatsapp.MsgStore.getModelsArray()) {
        const key = m.id?.id;
        if (wanted.has(key) && (m.type === 'ptt' || m.type === 'audio')) out[key] = idOf(m.id);
      }
      return out;
    },
    async downloadAudio({ msgId }) {
      if (!msgId) throw new Error('msgId obrigatório');
      const blob = await WPP.chat.downloadMedia(msgId);
      if (blob.size > 25 * 1024 * 1024) throw new Error('Áudio grande demais (máx. 25 MB).');
      return { b64: await blobToBase64(blob), mime: blob.type || 'audio/ogg' };
    },
    async sendText({ chatId, text }) {
      if (!chatId || !text) throw new Error('chatId e text obrigatórios');
      const r = await WPP.chat.sendTextMessage(chatId, text, { createChat: true });
      return { id: idOf(r?.id) };
    },
    async setInputText({ chatId, text }) {
      if (!chatId) throw new Error('chatId obrigatório');
      await WPP.chat.openChatBottom(chatId);
      await WPP.chat.setInputText(text || '', chatId);
      return { ok: true };
    },
    async openChat({ chatId }) {
      return { ok: await WPP.chat.openChatBottom(chatId) };
    },
  };

  window.addEventListener('message', async (event) => {
    if (event.source !== window || event.data?.source !== CS) return;
    const { id, method, params } = event.data;
    try {
      if (!methods[method]) throw new Error(`Método desconhecido: ${method}`);
      if (method !== 'status' && !window.WPP?.isFullReady) throw new Error('WhatsApp Web ainda carregando.');
      post({ id, result: await methods[method](params || {}) });
    } catch (err) {
      post({ id, error: err?.message || String(err) });
    }
  });

  // Events for the panel: new messages and chat changes.
  const timer = setInterval(() => {
    if (!window.WPP?.isFullReady) return;
    clearInterval(timer);
    WPP.on('chat.new_message', (msg) => {
      try {
        post({ event: 'new_message', data: serializeMsg(msg) });
      } catch {
        /* ignore malformed message */
      }
    });
    WPP.on('chat.active_chat', (chat) => post({ event: 'active_chat', data: chat ? serializeChat(chat) : null }));
    post({ event: 'ready' });
  }, 500);
})();
