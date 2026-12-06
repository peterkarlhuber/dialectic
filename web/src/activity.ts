// Live agent activity: readable step names for the CLI events of a running turn (F-014).
import { t } from './i18n.ts';

export interface AgentEvent { seq: number; ts: string; actor: string; kind: string; provider_type: string; text?: string; data?: Record<string, unknown> }

/** Readable name of a tool step ("Web search: query") instead of raw CLI event types such as item.started:web_search. */
export function toolLabel(e: AgentEvent): string {
  const d = (e.data ?? {}) as Record<string, unknown>;
  const tool = String(d.tool ?? d.name ?? '');
  const input = (d.input ?? {}) as Record<string, unknown>;
  const detail = String(d.query ?? input.query ?? input.url ?? input.pattern ?? input.file_path ?? input.description ?? '').replace(/\s+/g, ' ').trim();
  const name = /web_?search/i.test(tool) || e.kind === 'source' ? t('Web search') : /web_?fetch/i.test(tool) ? t('Open web page') : /^(shell|bash)$/i.test(tool) ? t('Run command')
    : /^(read|notebookread)$/i.test(tool) ? t('Read file') : /^(write|edit|multiedit|notebookedit)$/i.test(tool) ? t('Write file') : /^(grep|glob|ls)$/i.test(tool) ? t('Search files')
    : e.kind === 'plan' ? t('Plan') : e.kind === 'reasoning_summary' ? t('Thinking') : e.kind === 'error' ? t('Error') : e.kind === 'artifact' ? t('File created') : tool.startsWith('mcp:') ? t('Tool') : tool || t('Tool');
  return detail ? `${name}: ${detail.length > 70 ? `${detail.slice(0, 69)}…` : detail}` : name;
}

