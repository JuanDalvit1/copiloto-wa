// Validation for scheduled messages and reminders. Pure, tested in Node.

export const MAX_TEXT = 4000;

export function newId(prefix) {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Parse a "send at" value: ISO string, datetime-local string ("2026-12-21T14:30") or epoch ms.
 * Returns epoch ms or throws with a message for the person.
 */
export function parseWhen(value, now = Date.now()) {
  let ms;
  if (typeof value === 'number') ms = value;
  else if (typeof value === 'string' && value.trim()) ms = Date.parse(value.trim());
  else throw new Error('Informe data e hora.');
  if (!Number.isFinite(ms)) throw new Error('Data e hora inválidas.');
  if (ms < now + 30_000) throw new Error('Escolha um horário pelo menos 30 segundos no futuro.');
  if (ms > now + 366 * 24 * 3600_000) throw new Error('Escolha um horário dentro dos próximos 12 meses.');
  return ms;
}

export function validateScheduled({ chatId, chatName, text, when }, now = Date.now()) {
  if (typeof chatId !== 'string' || !/@(c|g)\.us$|@lid$/.test(chatId)) throw new Error('Conversa inválida.');
  const body = typeof text === 'string' ? text.trim() : '';
  if (!body) throw new Error('Escreva a mensagem.');
  if (body.length > MAX_TEXT) throw new Error(`Mensagem longa demais (máx. ${MAX_TEXT} caracteres).`);
  return {
    id: newId('msg'),
    kind: 'message',
    chatId,
    chatName: typeof chatName === 'string' ? chatName : '',
    text: body,
    when: parseWhen(when, now),
    status: 'pending',
    createdAt: now,
  };
}

export function validateReminder({ text, when, chatId, chatName }, now = Date.now()) {
  const body = typeof text === 'string' ? text.trim() : '';
  if (!body) throw new Error('Escreva o lembrete.');
  if (body.length > 500) throw new Error('Lembrete longo demais (máx. 500 caracteres).');
  return {
    id: newId('rem'),
    kind: 'reminder',
    chatId: typeof chatId === 'string' ? chatId : '',
    chatName: typeof chatName === 'string' ? chatName : '',
    text: body,
    when: parseWhen(when, now),
    status: 'pending',
    createdAt: now,
  };
}
