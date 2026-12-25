export type Platform = 'telegram' | 'discord' | 'whatsapp' | 'signal' | 'matrix' | 'msteams' | 'cli' | 'api';

export type ChatType = 'dm' | 'group';

export type MessageType = 'text' | 'command' | 'reply';

export interface NormalizedMessage {
  id: string;
  platform: Platform;
  chatId: string;
  chatType: ChatType;
  userId: string;
  userName: string;
  displayName?: string;
  text: string;
  timestamp: Date;
  replyToMessageId?: string;
  /** v657 — Volltext der referenzierten Nachricht (von Adapter direkt mitgeliefert,
   *  z.B. Telegram msg.reply_to_message.text). Wird vom message-pipeline in den
   *  LLM-Prompt als Reply-Kontext injiziert. */
  replyToText?: string;
  /** v657 — Sender der referenzierten Nachricht (z.B. 'Madh' oder 'Alfred Test Bot'). */
  replyToFrom?: string;
  attachments?: Attachment[];
  raw?: unknown;
  threadId?: string;
  metadata?: {
    scheduled?: boolean;
    /** v1964 — unbeaufsichtigte Runde (Schwachstellen A2): Skills erlauben nur Lesen und Planen; nur der Code setzt das */
    unbeaufsichtigt?: boolean;
    /** v2039 — Runde darf nur lesen: jeder Aufruf wird gegen den Lese-Katalog geprüft; nur der Code setzt das */
    nurLesen?: boolean;
    skipHistory?: boolean;
    tier?: import('./llm.js').ModelTier;
    /** Spec Stufe ultra U3 — Auslöser, wenn tier „ultra“ nicht ausdrücklich gewählt wurde (`gegenpruefung:<change>`, `eskalation:<grund>`) */
    ultraGrund?: string;
    /** Spec Stufe ultra U2.3 — Zeile „auf ultra gewechselt, weil …“, steht vor der Antwort (auch im gespeicherten Verlauf) */
    ultraEskalationZeile?: string;
    callbackQuery?: boolean;
    /** Real user chatId for scheduled tasks (which use isolated chatIds for conversation). */
    originalChatId?: string;
    /** v1211 — Werkzeuge, die dieser Lauf bekommt (deterministisch statt Keyword-Filter), z. B. bei Mail-Aufgaben. */
    allowedSkills?: string[];
    /** v1245 — Nachricht kommt aus der Terminal-Sitzung auf diesem Gerät (Name); steht im Prompt. */
    sitzungGeraet?: string;
    /** v1248 — Antwort stückweise liefern (Progress-Ereignisse kind=delta), z. B. für Vorlesen während des Schreibens. */
    stream?: boolean;
    /** v658 — Projekt-Chat: projectId für Kontext-Injection in der Pipeline */
    projectId?: string;
    /** v687 — Project-Chat: Refs auf Open-Items/Notes/Documents/Files die vom User
     *  via Toolbar oder @-Mention in den Chat eingefügt wurden. Pipeline löst sie
     *  zu Markdown-Blöcken in die User-Message vor dem LLM-Call. */
    contextRefs?: Array<{ kind: string; refId: string; label?: string }>;
    /** v890 — Project-Chat: CLI-Wahl des Pickers ('auto' = Projekt-Strategie, sonst
     *  konkrete CLI). Bestimmt nur welche CLI ein Agent-Lauf nutzt, nicht ob/welcher. */
    agentChoice?: string;
    /** v1347 — Anhänge einer vorausgegangenen Freigabe (schon zugestellt): werden mit der Antwort nur abgelegt. */
    ablageAnhaenge?: import('./skills.js').SkillResultAttachment[];
  };
}

export interface Attachment {
  type: 'image' | 'audio' | 'video' | 'document' | 'other';
  url?: string;
  mimeType?: string;
  fileName?: string;
  size?: number;
  data?: Buffer;
}

export interface InlineButton {
  text: string;
  callbackData: string;
}

export interface SendMessageOptions {
  replyToMessageId?: string;
  parseMode?: 'text' | 'markdown' | 'html';
  threadId?: string;
  replyMarkup?: {
    inlineKeyboard?: InlineButton[][];
  };
}

export type MessagingAdapterStatus = 'disconnected' | 'connecting' | 'connected' | 'error';

export interface MessagingAdapterEvents {
  message: [message: NormalizedMessage];
  error: [error: Error];
  connected: [];
  disconnected: [];
}
