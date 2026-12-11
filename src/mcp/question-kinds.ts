/**
 * Which tool answers which kind of question, for an agent's brief
 * (docs/design/30 §5). The kinds are the ones the 2026-11 reports benchmark
 * (10×, 1,420 weekly reports) showed to matter, checked on its built index
 * without a model:
 *
 *   - a timeline of one entity (progress at each month-end): knode_claims
 *     order=timeline answered in one call; the agent that started there scored
 *     0.93 on those questions, the grep agent 0.43;
 *   - who did what, and chains of it (the engineer who fixed X, the project
 *     that person owns): one v_relations query per entity lists every such
 *     edge with the sentence stating it; deep-hop answers that began with a
 *     structured call scored 1.00, those that only grepped 0.43;
 *   - lists and counts across the whole collection (who moved teams, which
 *     customers escalated, P1 incidents company-wide): one query or one
 *     knode_claims text= call returns the set, where grepping took up to 15
 *     calls;
 *   - a value as of a date: grep, not the claims. The documents change a
 *     setting under a code or short name after its first mention, and the
 *     claims kept only the first value ("最初定为15分钟"), so a claim there is
 *     a stale answer.
 *
 * `grep` and `read` name the tools the agent has for those two jobs: the MCP
 * knode_grep / knode_read, or a shell when the agent works on the files
 * themselves, so the same guide serves an agent that has grep and one that has
 * only the structured tools beside a shell.
 */
export function questionKindGuide(
  tools: { grep: string; read: string; tableFacts?: boolean } = {
    grep: 'knode_grep with context=3',
    read: 'knode_read with paths=[…] (several documents in one call, never one per call)',
  },
): string {
  const tableBullet = tools.tableFacts
    ? `\n- Financial statement or table values across documents (revenue, assets, payables, cash flows, margins across companies or periods): knode_table with metrics=[…] (plus companies/periods if scoped) returns the whole matrix with exact units/scales and path#Lline anchors in one call; always check \`missing\` and \`coverage.incompleteCells\` and verify any missing companies/periods plus key lines with ${tools.read} or ${tools.grep} instead of ranking or declining from a partial matrix.`
    : '';
  return `Pick the tool by the kind of question:
- How something changed over time (a metric or progress by week or month-end, a risk from raised to closed, a history): knode_claims subject=<entity> order="timeline" — its changes with their dates and sources, oldest first: replaced values are included, a value restated in later reports is one entry with its \`repeats\`, a weekly series one entry with its \`readings\` (fold=false lists every claim). Output only distinct state transitions/milestones (raised, changed, reassigned, closed) and fold unchanged weekly "still open" restatements; related=true adds what happened to the subject's members and parts.
- Who did what (fixed, raised, owns, escalated, moved), a chain of such hops ("the engineer who fixed X — which project do they own now?", or 3–4 hop geographic/entity chains), or everything about one person or project: once an intermediate entity name is known, ${tools.grep} directly in raw/docs/ first; use knode_graph_search / knode_search (mode="sag") or knode_query on v_relations when wording differs ("north of" vs "borders"), namesakes appear, or direct grep misses. If a forward hop is missing in the corpus, also search backwards from the question's target clause (meet-in-the-middle) while budget remains; if one bridge is truly unstated, state the verified endpoint evidence alongside the gap rather than a bare refusal.
- Lists, counts and rankings across the whole collection (every team, division or customer: "which people moved teams", "how many P1 incidents company-wide"): one knode_query (count / GROUP BY over v_claims, v_relations, v_entities) or knode_claims text="<word>". To count what was new in a period (incidents reported, risks raised, hires in a quarter): knode_claims with event_range and first_mention=true — a plain event_range also returns later follow-ups of older ones, marked followUp. Say which sources a count rests on: summaries and the reports they summarise can disagree.${tableBullet}
- Multi-entity fan-out (>=3 entities, e.g. top-N rankings with per-entity attributes such as employees, discoverers, birthplaces): batch-fetch via ONE knode_query (SQL on v_claims / v_table_facts) or knode_claims / knode_table before opening individual files, so budget remains to verify ranking criteria (e.g. total assets vs market cap) and every requested attribute.
- Global synthesis lists (broad themes, milestones, or impacts across many documents): inspect wiki/communities/ (or wiki/entities/) first for the thematic skeleton, verify key evidence thoroughly across raw/docs/ rather than stopping early after narrow capped greps, and synthesize related sub-details into 3–6 high-level core findings (never fragment into 12–20 atomic sub-facts even when maxItems is 20).
- Exact measurements, exclusions, renames, or a value now / as of a date: read the target entity's own primary document (or official summary table) with ${tools.read} / ${tools.grep} rather than trusting a passing or approximate figure in another article; check wiki/entities/ for former/predecessor names when a question specifies an entity's name at the time of an event; lead with current/standard values over historical/deprecated ones; for generic subjects within a broad topic (e.g., "the storm"), grep the question's distinctive phrasing across topic docs before picking an entity; and when sources state only a relative/broad period, check all relevant entities' docs for an exact date and quote the source phrasing verbatim without guessing an unstated year.
- An exact string, ID, name or number: ${tools.grep}.
- "Who or what is X" for an unfamiliar entity or alias: knode_resolve on the entity name (if empty or incomplete, verify with ${tools.grep} before declining); a passage that says something in other words: knode_search.
- Reading: ${tools.read}.
Structured results and wiki/ summaries are starting leads, not final proof: never stop at a summary or single snippet and do not let a wiki summary anchor you on an adjacent event — quote and cite the source document in raw/docs/, and verify causal/chronological sequence, qualifiers, exclusions, or later updates with ${tools.read} or ${tools.grep}.`;
}
