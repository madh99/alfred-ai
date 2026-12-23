import type { Echtheit } from './echtheit.js';

export interface EmailMessage {
  id: string;
  from: string;
  to: string[];
  subject: string;
  date: Date;
  read: boolean;
  preview?: string;
  hasAttachments?: boolean;
  /** Microsoft Graph conversationId — groups messages in the same thread. */
  conversationId?: string;
  /** Whether the user has replied to this email (detected via Sent Items check). */
  replied?: boolean;
  /** Email importance: high, normal, low. */
  importance?: 'high' | 'normal' | 'low';
  /** Microsoft inference classification: focused or other (junk/newsletter). */
  classification?: 'focused' | 'other';
}

export interface EmailDetail extends EmailMessage {
  body: string;
  bodyHtml?: string;
  cc?: string[];
  bcc?: string[];
  attachments?: EmailAttachment[];
  /** v2018 — Prüfergebnis des empfangenden Mailservers (DMARC) für die Absenderadresse */
  echtheit?: Echtheit;
  /** v2018 — liegt im Spam-Ordner oder Papierkorb; undefined = nicht feststellbar */
  aussortiert?: boolean;
}

export interface EmailAttachment {
  id: string;
  name: string;
  contentType: string;
  size: number;
}

export interface SendEmailAttachment {
  fileName: string;
  data: Buffer;
  contentType: string;
}

export interface SendEmailInput {
  to: string;
  subject: string;
  body: string;
  cc?: string;
  replyTo?: string;
  isHtml?: boolean;
  attachments?: SendEmailAttachment[];
}

export abstract class EmailProvider {
  /**
   * v861 — Provider-Typ für ID-Routing. Microsoft-Graph-IDs (AAMk…) können
   * vom Email-Skill automatisch zum Microsoft-Provider geroutet werden,
   * statt im IMAP-Provider an parseInt() zu scheitern.
   */
  abstract readonly providerType: 'microsoft' | 'imap';
  abstract initialize(): Promise<void>;
  /** v1433 B12 — Adresse des Kontos (für den Abgleich mit Geräte-Outlook); undefined = unbekannt */
  async eigeneAdresse(): Promise<string | undefined> { return undefined; }
  abstract fetchInbox(count: number): Promise<EmailMessage[]>;
  abstract readMessage(id: string): Promise<EmailDetail>;
  abstract searchMessages(query: string, count: number): Promise<EmailMessage[]>;
  abstract sendMessage(input: SendEmailInput): Promise<{ messageId: string }>;
  abstract listFolders(): Promise<string[]>;
  abstract fetchFolder(folder: string, count: number): Promise<EmailMessage[]>;
  abstract downloadAttachment(messageId: string, attachmentId: string): Promise<Buffer>;

  /** Search emails and extract structured data server-side. Not all providers support this. */
  async extractFromSearch(
    _query: string,
    _maxResults: number,
    _fields: string[],
    _dateFrom?: string,
    _dateTo?: string,
  ): Promise<Array<{ id: string; from: string; subject: string; date: string; preview: string; amount?: string; currency?: string }>> {
    throw new Error('Extract is not supported by this email provider.');
  }

  /** Create a draft email without sending. Not all providers support this. */
  async createDraft(_input: SendEmailInput): Promise<{ messageId: string }> {
    throw new Error('Draft creation is not supported by this email provider.');
  }

  /** Forward a message. Not all providers support this. */
  async forwardMessage(_messageId: string, _to: string, _comment?: string): Promise<{ messageId: string }> {
    throw new Error('Email forwarding is not supported by this email provider.');
  }
}
