// TEST-ONLY sample data for the screenshot gallery (docs/screenshots). A FakeRunner script that answers like a real
// mathematics debate, so the UI can be shown with realistic content. Nothing here comes from a real provider; every
// screen that uses it carries the "Sample data · FakeRunner" banner added by ui-test/gallery.ts.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FakeScript } from '../src/fake-runner.ts';
import type { NormalizedEvent } from '../../poc/src/events.ts';

const turn = (message: string, o: { conclude?: boolean; next?: string; insights?: string[]; issues?: string[] } = {}) => ({
  message_markdown: message, recommendation: o.conclude ? 'conclude' : 'continue', next_step: o.next ?? '', new_insights: o.insights ?? [], unresolved_issues: o.issues ?? [], refs: [] });

const ANALYST = [
  turn(`## Erste Einschätzung

Für $f(n) = n^2 + n + 41$ habe ich alle Werte für $n = 0 \\dots 39$ berechnet und mit einem deterministischen Primtest geprüft: **alle 40 Werte sind prim**.

| n | f(n) | prim |
|---:|---:|:---:|
| 0 | 41 | ✓ |
| 10 | 151 | ✓ |
| 39 | 1601 | ✓ |
| 40 | 1681 | ✗ (= 41²) |

Bei $n = 40$ gilt $f(40) = 40^2 + 40 + 41 = 41^2$. Das Polynom liefert also **nicht immer** Primzahlen. Allgemein ist $f(41k)$ durch 41 teilbar.

**These:** Kein nichtkonstantes Polynom mit ganzzahligen Koeffizienten liefert für alle $n$ Primzahlen.`, { insights: ['f(n) prim für n = 0…39', 'f(40) = 41²'], issues: ['Warum gerade 40 aufeinanderfolgende Primzahlen?'] }),
  turn(`## Beweis der allgemeinen Aussage

Sei $P$ nichtkonstant mit $P(1) = p$ prim. Für alle $k$ gilt $P(1 + kp) \\equiv P(1) \\equiv 0 \\pmod p$. Da $|P(1+kp)| \\to \\infty$, ist $P(1+kp)$ für großes $k$ ein echtes Vielfaches von $p$ — also zusammengesetzt. ∎

Zum Vorschlag des Explorers (Heegner-Zahlen): Die Verbindung ist korrekt, aber der Satz von **Rabinowitsch** (1913) sagt präzise: $n^2 + n + q$ ist für $n = 0 \\dots q-2$ genau dann prim, wenn $\\mathbb{Q}(\\sqrt{1-4q})$ Klassenzahl 1 hat. Für $q = 41$ ist $1 - 4q = -163$.

Die Ulam-Spirale halte ich dagegen für eine **Visualisierung**, nicht für einen Beleg.`, { insights: ['Allgemeiner Beweis über Kongruenz mod p', 'Rabinowitsch-Kriterium'], issues: ['Ist die Diagonalen-Häufung in der Ulam-Spirale mehr als ein Artefakt?'] }),
  turn(`## Prüfung der Dichte-Behauptung

Ich habe die Zählung des Explorers nachgerechnet (Datei \`euler_scan.py\`): Unter $n < 10^6$ sind **26,1 %** der Werte prim, gegenüber etwa 7 % bei einem zufälligen Polynom gleicher Größe. Das bestätigt die Hardy–Littlewood-Vorhersage (Konstante $C \\approx 3{,}32$).

Damit ist die Häufung **real**, aber vollständig durch die fehlenden kleinen Primteiler erklärt — kein eigenes Phänomen der Spirale. Ich sehe den Dissens als geklärt, sofern der Explorer zustimmt.`, { conclude: true, insights: ['Primanteil 26,1 % unter n < 10^6'] }),
];

const EXPLORER = [
  turn(`## Ein anderer Blickwinkel

Die 40 Primzahlen sind kein Zufall: $-163$ ist die größte **Heegner-Zahl**. Der Ring $\\mathbb{Z}[\\tfrac{1+\\sqrt{-163}}{2}]$ hat eindeutige Primfaktorzerlegung, und genau das verhindert kleine Primteiler von $f(n)$.

Nebenbei erklärt das auch die berühmte Fast-Ganzzahl
$$e^{\\pi\\sqrt{163}} \\approx 640320^3 + 743{,}99999999999925\\dots$$

**Idee:** In der Ulam-Spirale liegen die Werte von $f$ auf einer Diagonale, die auffällig dicht mit Primzahlen besetzt ist. Ich schlage vor, die Dichte entlang dieser Diagonale zu messen.`, { insights: ['−163 ist die größte Heegner-Zahl', 'Fast-Ganzzahl e^{π√163}'], issues: ['Dichte entlang der Diagonale messen'] }),
  turn(`## Messung statt Vermutung

Ich habe \`euler_scan.py\` geschrieben und veröffentlicht: Es zählt Primzahlen in $f(n)$ für $n < 10^6$ und schreibt \`dichte.csv\`.

Ergebnis: Die Diagonale ist etwa **3,3-mal** so dicht wie der Durchschnitt. Ich halte das weiterhin für mehr als ein Artefakt — die Spirale macht eine algebraische Eigenschaft *sichtbar*, die man sonst übersieht.

Dem Beweis des Analysten (Kongruenz mod $p$) stimme ich vollständig zu.`, { insights: ['Diagonale ≈ 3,3-mal dichter'], issues: ['Artefakt oder Struktur?'] }),
  turn(`## Einigung

Einverstanden: Die Dichte ist real und vollständig durch die Klassenzahl-1-Eigenschaft erklärt. „Mehr als ein Artefakt" heißt für mich genau das — die Spirale zeigt eine echte Struktur, sie beweist sie nicht.

Offen bleibt aus meiner Sicht nur, ob es Polynome höheren Grades mit noch längeren Primketten gibt (bekannter Rekord: 57 verschiedene Primwerte, Dress–Landreau 2002).`, { conclude: true, issues: ['Längere Primketten bei Polynomen höheren Grades?'] }),
];

const SOURCES: Record<'analyst' | 'explorer', Array<{ url: string; title: string }>> = {
  analyst: [{ url: 'https://oeis.org/A005846', title: 'A005846 Primes of the form n^2 + n + 41' }, { url: 'https://en.wikipedia.org/wiki/Heegner_number', title: 'Heegner number' }],
  explorer: [{ url: 'https://en.wikipedia.org/wiki/Ulam_spiral', title: 'Ulam spiral' }, { url: 'https://mathworld.wolfram.com/Prime-GeneratingPolynomial.html', title: 'Prime-Generating Polynomial' }],
};

const ev = (provider: 'codex' | 'claude', kind: NormalizedEvent['kind'], data: Record<string, unknown>): NormalizedEvent => ({ kind, provider, providerType: provider === 'codex' ? 'command_execution' : 'tool_use', data });

function debateEvents(role: 'analyst' | 'explorer', k: number, p: 'codex' | 'claude'): NormalizedEvent[] {
  const src = SOURCES[role][k % 2]!;
  const code = role === 'analyst' ? 'from sympy import isprime\nprint(all(isprime(n*n+n+41) for n in range(40)), (40*40+40+41) == 41**2)' : 'python3 euler_scan.py --limit 1000000';
  const out = role === 'analyst' ? 'True True' : 'diagonal density 0.261, baseline 0.079, ratio 3.30';
  return [{ kind: 'session_ref', provider: p, providerType: 'fake', data: { session_id: `00000000-0000-4000-8000-${role === 'analyst' ? '0000000000a1' : '0000000000e1'}` } },
    ev(p, 'plan', { steps: ['Werte berechnen', 'Quellen prüfen', 'Antwort formulieren'] }),
    ev(p, 'tool_start', { tool: 'python', input: code }), ev(p, 'tool_end', { tool: 'python', output: out }),
    ev(p, 'source', { url: src.url, title: src.title }),
    ...(role === 'explorer' ? [ev(p, 'tool_start', { tool: 'WebFetch', id: `wf-${k}`, input: { url: src.url } }), ev(p, 'tool_end', { tool: 'WebFetch', id: `wf-${k}`, output: `${src.title} (fetched)` })] : [])];
}

const NB: Array<Array<{ type: string; title: string; body: string; lifecycle: string; evidence: string; pos?: 'both' | 'split' }>> = [
  [{ type: 'hypothesis', title: 'n² + n + 41 ist für n = 0…39 prim', body: 'Alle 40 Werte wurden mit einem deterministischen Primtest geprüft.', lifecycle: 'active', evidence: 'supported' },
    { type: 'counterexample', title: 'f(40) = 41² ist zusammengesetzt', body: '40² + 40 + 41 = 1681 = 41². Allgemein ist f(41k) durch 41 teilbar.', lifecycle: 'resolved', evidence: 'supported' },
    { type: 'definition', title: 'Heegner-Zahl', body: 'd mit Klassenzahl 1 von Q(√−d); die größte ist 163.', lifecycle: 'active', evidence: 'supported' },
    { type: 'question', title: 'Gibt es ein Polynom, das nur Primzahlen liefert?', body: 'Nichtkonstant, ganzzahlige Koeffizienten, alle n ≥ 0.', lifecycle: 'active', evidence: 'proposed' }],
  [{ type: 'proof', title: 'Kein nichtkonstantes Polynom liefert nur Primzahlen', body: 'P(1+kp) ≡ P(1) ≡ 0 (mod p) für P(1) = p; für großes k ist |P(1+kp)| > p.', lifecycle: 'resolved', evidence: 'supported' },
    { type: 'finding', title: 'Rabinowitsch-Kriterium erklärt die Primkette', body: 'n² + n + q prim für n = 0…q−2 ⇔ Klassenzahl h(1−4q) = 1.', lifecycle: 'active', evidence: 'supported' },
    { type: 'disagreement', title: 'Ist die Diagonalen-Häufung in der Ulam-Spirale mehr als ein Artefakt?', body: 'Analyst: nur Visualisierung. Explorer: sichtbare algebraische Struktur.', lifecycle: 'unresolved', evidence: 'mixed', pos: 'split' }],
  [{ type: 'evidence', title: 'Primanteil 26,1 % für n < 10⁶', body: 'euler_scan.py: Diagonale ≈ 3,3-mal dichter als der Durchschnitt; entspricht Hardy–Littlewood C ≈ 3,32.', lifecycle: 'active', evidence: 'supported', pos: 'both' },
    { type: 'next_step', title: 'Polynome höheren Grades mit längeren Primketten prüfen', body: 'Bekannter Rekord: 57 verschiedene Primwerte (Dress–Landreau 2002).', lifecycle: 'active', evidence: 'proposed' }],
  [{ type: 'idea', title: 'Fast-Ganzzahl e^{π√163} als Nebenprodukt', body: 'Folgt aus derselben Klassenzahl-1-Eigenschaft (j-Invariante).', lifecycle: 'active', evidence: 'supported' }],
];

export interface DemoOptions { agentDelayMs: number; observerDelayMs: number; finalDelayMs?: number }

/** Realistic sample answers (German discussion language). Deterministic per role and call count. */
export function demoScript(o: DemoOptions): FakeScript { return withDemoUsage(demoTurns(o)); }

/** Sample usage in the exact shape the CLIs report it (TEST-ONLY): Codex thread totals and Claude Code session totals are
 *  cumulative per native session, so the app has to reduce resumed calls to their own share. Sizes are plausible, not real. */
export function withDemoUsage(inner: FakeScript): FakeScript {
  const cum = new Map<string, { i: number; c: number; w: number; o: number; r: number; cost: number; calls: number }>();
  const firstCodex = new Set<string>();
  let k = 0;
  return (req, n) => {
    const s = inner(req, n);
    if (s.result.status !== 'complete') return s;
    const ref = req.resumeRef ?? `00000000-0000-4000-8000-${(0xd000 + ++k).toString(16).padStart(12, '0')}`;
    const t = cum.get(ref) ?? { i: 0, c: 0, w: 0, o: 0, r: 0, cost: 0, calls: 0 };
    t.calls++;
    const big = req.schema === 'report' ? 2.2 : req.schema === 'notebook-update' ? 1.4 : 1;
    const j = 0.8 + ((n * 37) % 41) / 100; // deterministic variation
    const ctx = Math.round((12_000 + t.calls * 5_500) * big * j); const out = Math.round((1_600 + (n % 5) * 420) * big * j);
    let model = req.model;
    if (req.provider === 'openai') { t.i += ctx; t.c += Math.round(ctx * 0.72); t.o += out; t.r += Math.round(out * 0.55); }
    else {
      model = req.model === 'opus' ? 'claude-opus-5-5' : req.model === 'sonnet' ? 'claude-sonnet-5-5' : req.model;
      const p = model === 'claude-opus-5-5' ? { i: 4, w: 5, r: 0.2, o: 20 } : { i: 2, w: 2.5, r: 0.1, o: 10 };
      const fresh = 40 + (n % 7) * 9; const read = Math.round(ctx * 0.8); const write = ctx - read - fresh;
      t.i += fresh; t.c += read; t.w += write; t.o += out; t.cost += (fresh * p.i + read * p.r + write * p.w + out * p.o) / 1e6;
    }
    cum.set(ref, t);
    // rc.4 sample of a missing measurement: the 1st call of the first Codex thread reports no usage, so the next
    // call's thread total covers both and is shown as "only known together" (never attributed to one call).
    if (req.provider === 'openai' && t.calls === 1 && !firstCodex.size) { firstCodex.add(ref); return { ...s, result: { ...s.result, sessionRef: ref, usage: undefined } }; }
    const usage = req.provider === 'openai' ? { input_tokens: t.i, cached_input_tokens: t.c, cache_write_input_tokens: 0, output_tokens: t.o, reasoning_output_tokens: t.r }
      : { usage: { input_tokens: t.i, cache_read_input_tokens: t.c, cache_creation_input_tokens: t.w, output_tokens: t.o, cache_creation: { ephemeral_5m_input_tokens: t.w, ephemeral_1h_input_tokens: 0 } },
        modelUsage: { [model]: { inputTokens: t.i, outputTokens: t.o, cacheReadInputTokens: t.c, cacheCreationInputTokens: t.w, webSearchRequests: 0, costUSD: Math.round(t.cost * 1e6) / 1e6, costBasis: 'list' } },
        total_cost_usd_reported: Math.round(t.cost * 1e6) / 1e6 };
    return { ...s, result: { ...s.result, sessionRef: ref, usage } };
  };
}

function demoTurns(o: DemoOptions): FakeScript {
  const count = { analyst: 0, explorer: 0 } as Record<'analyst' | 'explorer', number>;
  return (req, n) => {
    const ts = Number(/through_seq = (\d+)/.exec(req.prompt)?.[1] ?? 0);
    if (req.schema === 'notebook-update') {
      const base = Number(/base_version = (\d+)/.exec(req.prompt)?.[1] ?? 0);
      const msgs = [...req.prompt.matchAll(/([0-9a-f-]{36}) \((analyst|explorer) r\d+\)/g)].map((m) => ({ id: m[1]!, role: m[2] as 'analyst' | 'explorer' }));
      const of = (r: 'analyst' | 'explorer') => msgs.filter((m) => m.role === r).at(-1);
      const ref = (r: 'analyst' | 'explorer') => { const m = of(r); return m ? [{ kind: 'message', id: m.id }] : [{ kind: 'brief', id: 'v1' }]; };
      const stage = NB[Math.min(base, NB.length - 1)]!;
      const changes = stage.map((it, i) => {
        const who: 'analyst' | 'explorer' = i % 2 ? 'explorer' : 'analyst';
        const positions = it.pos === 'split' ? [{ actor: 'analyst', statement: 'Nur eine Visualisierung, kein Beleg.', refs: ref('analyst') }, { actor: 'explorer', statement: 'Macht eine echte algebraische Struktur sichtbar.', refs: ref('explorer') }]
          : it.pos === 'both' ? [{ actor: 'analyst', statement: 'Nachgerechnet und bestätigt.', refs: ref('analyst') }, { actor: 'explorer', statement: 'Gemessen mit euler_scan.py.', refs: ref('explorer') }]
          : [{ actor: who, statement: it.title, refs: ref(who) }];
        return { operation: 'create', item_id: null, expected_revision: null, type: it.type, title: base >= NB.length ? `${it.title} (${base})` : it.title, body: it.body, lifecycle: it.lifecycle,
          evidence_status: it.evidence, positions, refs: ref(who), reason: 'neu in diesem Abschnitt der Diskussion' };
      });
      const overview = ['Beide Agenten bestätigen die 40 Primwerte und den Gegenbeispiel-Fall n = 40.', 'Allgemeiner Beweis liegt vor; offen ist nur noch die Bewertung der Ulam-Spirale.',
        'Die Dichte ist gemessen und erklärt; der Dissens ist inhaltlich ausgeräumt.', 'Ergänzende Ideen gesammelt; Diskussion ist reif für den Bericht.'][Math.min(base, 3)]!;
      return { delayMs: o.observerDelayMs, result: { status: 'complete', reason: 'none', structured: { base_version: base, through_seq: ts, overview, changes }, sessionRef: '00000000-0000-4000-8000-0000000000b1' } };
    }
    if (req.schema === 'review') {
      const hash = /draft_sha256 = ([a-f0-9]{64})/.exec(req.prompt)?.[1] ?? '0'.repeat(64);
      const f = req.role === 'analyst'
        ? [{ code: 'analyst-proof-scope', severity: 'medium', description: 'Der Beweis setzt P(1) = p prim voraus; der Fall, dass P(1) keine Primzahl ist, fehlt.', recommendation: 'Ein beliebiges n₀ mit P(n₀) = p > 1 wählen.', refs: [] }]
        : [{ code: 'explorer-density-source', severity: 'low', description: 'Die Hardy–Littlewood-Konstante wird ohne Quelle genannt.', recommendation: 'Quelle (OEIS/MathWorld) ergänzen.', refs: [] }];
      return { delayMs: o.finalDelayMs ?? o.agentDelayMs, result: { status: 'complete', reason: 'none', structured: { draft_sha256: hash, reviewer: req.role, findings: f, limitations: [] } } };
    }
    if (req.schema === 'report') {
      const profile = /profile = ([a-z_]+)/.exec(req.prompt)?.[1] ?? 'mathematics';
      const ids = [...new Set([...req.prompt.matchAll(/FINDING ((?:E\d+-)?R[AE]\d+)/g)].map((m) => m[1]!))];
      const revised = /REVISION of the final report/.test(req.prompt);
      const report = `## Ergebnis

Das Polynom $f(n) = n^2 + n + 41$ liefert für $n = 0 \\dots 39$ ausschließlich Primzahlen; $f(40) = 41^2$ ist das erste Gegenbeispiel.

## Begründung

1. **Kein Polynom liefert nur Primzahlen.** Ist $P(n_0) = p > 1$, so ist $P(n_0 + kp) \\equiv 0 \\pmod p$ für alle $k$${revised ? ' (für ein beliebiges $n_0$, nicht nur $n_0 = 1$)' : ''}.
2. **Warum gerade 40 Werte?** Nach Rabinowitsch ist $n^2 + n + q$ genau dann für $n = 0 \\dots q-2$ prim, wenn $\\mathbb{Q}(\\sqrt{1-4q})$ Klassenzahl 1 hat; $1 - 4\\cdot 41 = -163$ ist die größte Heegner-Zahl.
3. **Dichte.** Für $n < 10^6$ sind 26,1 % der Werte prim (Explorer, \`euler_scan.py\`; vom Analysten nachgerechnet)${revised ? ', im Einklang mit der Hardy–Littlewood-Konstante $C \\approx 3{,}32$ (MathWorld)' : ''}.

| Aussage | Status |
|---|---|
| 40 Primwerte | belegt |
| Allgemeiner Unmöglichkeitsbeweis | bewiesen |
| Ulam-Diagonale | Struktur, kein eigenständiger Beleg |

## Herkunft der Ideen
Fragestellung vom Owner; Heegner-Bezug und Dichtemessung vom Explorer; Beweis und Nachrechnung vom Analysten.`;
      return { delayMs: o.finalDelayMs ?? o.agentDelayMs, result: { status: 'complete', reason: 'none', structured: { title: 'Primzahlen aus n² + n + 41', profile, through_seq: ts,
        summary_markdown: `Das Euler-Polynom liefert genau 40 Primzahlen in Folge, weil −163 die größte Heegner-Zahl ist; kein nichtkonstantes Polynom liefert nur Primzahlen${revised ? ' (Beweis für beliebiges n₀)' : ''}.`,
        report_markdown: report, limitations: ['Dichte nur bis n < 10⁶ gemessen.'], unresolved_questions: ['Längere Primketten bei Polynomen höheren Grades?'], refs: [],
        review_dispositions: ids.map((id) => ({ finding_id: id, status: 'applied', reason: 'im Bericht ergänzt', refs: [] })) } } };
    }
    const role = req.role === 'explorer' ? 'explorer' : 'analyst';
    const k = count[role]++;
    if (role === 'explorer' && req.workspace) {
      mkdirSync(req.workspace, { recursive: true });
      writeFileSync(join(req.workspace, 'euler_scan.py'), `# Zählt Primwerte von n^2+n+41\nfrom sympy import isprime\nN = ${k >= 1 ? '1_000_000' : '10_000'}\nhits = sum(isprime(n*n+n+41) for n in range(N))\nprint(f"density {hits/N:.3f}")\n`);
      if (k >= 1) writeFileSync(join(req.workspace, 'dichte.csv'), 'limit,primes,density\n1000,581,0.581\n100000,31703,0.317\n1000000,261081,0.261\n');
    }
    const s = (role === 'analyst' ? ANALYST : EXPLORER)[Math.min(k, 2)]!;
    const p = req.provider === 'openai' ? 'codex' : 'claude';
    return { delayMs: o.agentDelayMs, events: debateEvents(role, k, p), result: { status: 'complete', reason: 'none', sessionRef: `00000000-0000-4000-8000-${role === 'analyst' ? '0000000000a1' : '0000000000e1'}`,
      structured: { ...s }, finalText: JSON.stringify(s) } };
  };
}
