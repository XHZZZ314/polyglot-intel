import type {
  CoreLang,
  Domain,
  FalseFriendAlert,
  LexicalLedgerRow,
  StudyBundle,
  StudySentence,
  ThesisCardRow,
  TrackARequest,
  TrackAResponse,
  TrackBRequest,
  TrackBResponse,
} from "@polyglot-intel/contracts";
import * as api from "./api";
import {
  isByokAiConfigured,
  isWorkerReachableConfigured,
  resolveAiEndpointConfig,
} from "./appSettings";
import {
  FALSE_FRIENDS_DE,
  FALSE_FRIENDS_JA,
  crossOriginHttpPostJson,
  detectLanguage,
} from "./localArticleParser";

export interface TrackAContext {
  activeBundle?: StudyBundle | null;
  sentence?: StudySentence | null;
  lexicalLedger?: LexicalLedgerRow[];
  isOffline?: boolean;
}

export interface TrackBContext {
  activeBundle?: StudyBundle | null;
  thesisCards?: ThesisCardRow[];
  isOffline?: boolean;
}

function sliceByCodePointsLocal(text: string, start: number, end: number): string {
  const cps = Array.from(text);
  const s = Math.max(0, Math.min(start, cps.length));
  const e = Math.max(s, Math.min(end, cps.length));
  return cps.slice(s, e).join("");
}

function findMatchingSentence(
  req: TrackARequest,
  ctx?: TrackAContext
): StudySentence | null {
  if (ctx?.sentence) return ctx.sentence;
  const bundle = ctx?.activeBundle;
  if (!bundle) return null;

  if (req.sentence_id) {
    for (const para of bundle.paragraphs) {
      const hit = para.sentences.find((s) => s.sid === req.sentence_id);
      if (hit) return hit;
    }
  }
  const needle = req.selected_text.trim().toLowerCase();
  if (!needle) return null;
  for (const para of bundle.paragraphs) {
    const hit = para.sentences.find(
      (s) =>
        s.rawText.toLowerCase().includes(needle) ||
        needle.includes(s.rawText.toLowerCase())
    );
    if (hit) return hit;
  }
  return null;
}

function resolveLang(req: TrackARequest, ctx?: TrackAContext): CoreLang {
  if (req.lang) return req.lang;
  const bLang = ctx?.activeBundle?.lang;
  if (bLang === "en" || bLang === "ja" || bLang === "de") return bLang;
  return detectLanguage(req.selected_text);
}

function extractJsonObject(raw: string): Record<string, unknown> | null {
  const cleaned = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(cleaned.slice(start, end + 1)) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

async function callByokAiJson(
  systemPrompt: string,
  userPrompt: string
): Promise<Record<string, unknown> | null> {
  if (!isByokAiConfigured()) return null;
  const cfg = resolveAiEndpointConfig();

  try {
    if (cfg.provider === "gemini") {
      const url = `${cfg.baseUrl}/models/${encodeURIComponent(
        cfg.model
      )}:generateContent?key=${encodeURIComponent(cfg.apiKey)}`;
      const res = await crossOriginHttpPostJson(
        url,
        {
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents: [{ role: "user", parts: [{ text: userPrompt }] }],
          generationConfig: {
            temperature: 0.3,
            responseMimeType: "application/json",
          },
        },
        { timeoutMs: 22_000 }
      );
      if (res.status < 200 || res.status >= 300) return null;
      const data = res.json as {
        candidates?: Array<{
          content?: { parts?: Array<{ text?: string }> };
        }>;
      } | null;
      const text = data?.candidates?.[0]?.content?.parts?.[0]?.text ?? "";
      return extractJsonObject(text);
    }

    if (cfg.provider === "openai") {
      const url = `${cfg.baseUrl}/chat/completions`;
      const res = await crossOriginHttpPostJson(
        url,
        {
          model: cfg.model,
          temperature: 0.3,
          response_format: { type: "json_object" },
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: userPrompt },
          ],
        },
        {
          headers: { Authorization: `Bearer ${cfg.apiKey}` },
          timeoutMs: 22_000,
        }
      );
      if (res.status < 200 || res.status >= 300) return null;
      const data = res.json as {
        choices?: Array<{ message?: { content?: string } }>;
      } | null;
      const text = data?.choices?.[0]?.message?.content ?? "";
      return extractJsonObject(text);
    }
  } catch {
    return null;
  }
  return null;
}

function buildSpokenRewrite(
  text: string,
  lang: CoreLang,
  sentence: StudySentence | null,
  ledger: LexicalLedgerRow[]
): string {
  const snippet = text.trim();

  if (lang === "ja") {
    const core = snippet.replace(/[。！？]+$/, "");
    if (core.includes("検討")) {
      return `口語なら：「${core.replace("検討している", "どうするか考えている").replace("検討", "チェック")}」って感じだよ。`;
    }
    return `会話っぽく言うと：「要するに、${core.slice(0, 48)}${core.length > 48 ? "…" : ""}っていう流れなんだよね。」`;
  }

  if (lang === "de") {
    const core = snippet.replace(/[.!?]+$/, "");
    return `Alltagssprache: Kurz gesagt heißt das – ${core
      .replace(/\bhat\b/i, "will")
      .replace(/\beingebracht\b/i, "auf den Tisch bringen")
      .replace(/\bstößt\b/i, "kommt")
      .slice(0, 88)}${core.length > 88 ? "…" : ""}.`;
  }

  // English: rewrite formal news register into natural spoken English using known spoken counterparts
  let spoken = snippet;
  const formalReplacements: Array<[RegExp, string]> = [
    [/\bclimbed sharply\b/gi, "jumped quickly"],
    [/\banticipated\b/gi, "expected"],
    [/\bpared\b/gi, "trimmed back"],
    [/\bwarehouse\b/gi, "hold onto"],
    [/\bincurs\b/gi, "ends up costing"],
    [/\bprunes\b/gi, "cuts out"],
    [/\bmitigates\b/gi, "helps reduce"],
    [/\boutweighs\b/gi, "is bigger than"],
    [/\bentrenched\b/gi, "locked in"],
    [/\babruptly\b/gi, "all of a sudden"],
    [/\bconcession\b/gi, "price discount"],
    [/\bcaution against\b/gi, "warn not to"],
    [/\bsubsequent\b/gi, "later"],
    [/\bsubstantial\b/gi, "big"],
    [/\bcommenced\b/gi, "started"],
  ];

  for (const [pattern, repl] of formalReplacements) {
    spoken = spoken.replace(pattern, repl);
  }

  for (const row of ledger) {
    if (row.lang !== "en" || !row.spoken_counterpart) continue;
    const escaped = row.lemma.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`\\b${escaped}(?:s|ed|ing)?\\b`, "i");
    if (re.test(spoken)) {
      spoken = spoken.replace(re, row.spoken_counterpart);
    }
  }

  if (spoken === snippet && sentence?.targets.length) {
    const t = sentence.targets[0];
    return `Put simply, "${snippet.slice(0, 76)}${
      snippet.length > 76 ? "..." : ""
    }" — here "${t.lemma}" basically means ${t.inlineGloss}.`;
  }
  return spoken === snippet
    ? `Simply put: ${snippet.charAt(0).toLowerCase()}${snippet.slice(1)}`
    : spoken;
}

export function buildLocalTrackA(
  req: TrackARequest,
  ctx?: TrackAContext
): TrackAResponse {
  const lang = resolveLang(req, ctx);
  const sentence = findMatchingSentence(req, ctx);
  const ledger = ctx?.lexicalLedger ?? [];
  const snippet = req.selected_text.trim();
  const syntaxNotes: string[] = [];
  const falseFriends: FalseFriendAlert[] = [];
  const seenFf = new Set<string>();

  const addFf = (alert: FalseFriendAlert) => {
    const k = alert.term.toLowerCase();
    if (seenFf.has(k)) return;
    seenFf.add(k);
    falseFriends.push(alert);
  };

  if (sentence) {
    const subjects = sentence.xray.subjectRanges
      .map(([s, e]) => sliceByCodePointsLocal(sentence.rawText, s, e).trim())
      .filter(Boolean);
    const verbs = sentence.xray.verbRanges
      .map(([s, e]) => sliceByCodePointsLocal(sentence.rawText, s, e).trim())
      .filter(Boolean);
    const objects = sentence.xray.objectRanges
      .map(([s, e]) => sliceByCodePointsLocal(sentence.rawText, s, e).trim())
      .filter(Boolean);
    const dims = sentence.xray.dimClauseRanges
      .map(([s, e]) => sliceByCodePointsLocal(sentence.rawText, s, e).trim())
      .filter(Boolean);

    if (subjects.length > 0 || verbs.length > 0) {
      syntaxNotes.push(
        `主干拆解：主语「${subjects.join(" / ") || "隐含主语"}」+ 核心谓语「${
          verbs.join(" / ") || "见原文"
        }」${objects.length > 0 ? ` + 宾语「${objects.join(" / ")}」` : ""}。`
      );
    }
    if (dims.length > 0) {
      syntaxNotes.push(
        `修饰与背景从句：「${dims[0].slice(0, 60)}${
          dims[0].length > 60 ? "…" : ""
        }」补充时间、条件或原因边界，阅读时可先抓主句再回看细节。`
      );
    }

    for (const t of sentence.targets.slice(0, 3)) {
      syntaxNotes.push(
        `重点词汇「${t.lemma}」：${t.inlineGloss}${
          t.etymologyOrTransfer ? `（${t.etymologyOrTransfer}）` : ""
        }`
      );
      if (t.falseFriendNote) {
        addFf({
          term: t.lemma,
          misleadingZh: "易按字面直译误解",
          actualMeaning: t.falseFriendNote,
        });
      }
    }

    const morph = sentence.jaDeMorphology;
    if (morph?.satzklammerArc) {
      const aux = sliceByCodePointsLocal(
        sentence.rawText,
        morph.satzklammerArc.auxRange[0],
        morph.satzklammerArc.auxRange[1]
      );
      const endV = sliceByCodePointsLocal(
        sentence.rawText,
        morph.satzklammerArc.verbEndRange[0],
        morph.satzklammerArc.verbEndRange[1]
      );
      syntaxNotes.push(
        `德语句框结构：助动词「${aux}」位于第二位，核心动词「${endV}」压在句尾，两头合起来表达完整动作。`
      );
    }
    if (morph?.compoundSplits && morph.compoundSplits.length > 0) {
      const splitDesc = morph.compoundSplits
        .slice(0, 2)
        .map((c) => `${c.word} = ${c.parts.join(" + ")} → ${c.meaningZh}`)
        .join("；");
      syntaxNotes.push(`复合词拆解：${splitDesc}`);
    }
    if (morph?.verbLego && morph.verbLego.length > 0) {
      const vl = morph.verbLego[0];
      syntaxNotes.push(
        `日语动词形态：「${vl.surface}」可拆为 ${vl.bricks.join(" + ")}（${vl.meaningZh}）。`
      );
    }
    for (const ff of morph?.falseFriends ?? []) {
      addFf(ff);
    }
  }

  // Scan false friends directly in selected_text as well
  if (lang === "ja") {
    for (const [term, alert] of Object.entries(FALSE_FRIENDS_JA)) {
      if (snippet.includes(term)) addFf(alert);
    }
  } else if (lang === "de") {
    for (const [term, alert] of Object.entries(FALSE_FRIENDS_DE)) {
      if (new RegExp(`\\b${term}\\b`, "i").test(snippet)) addFf(alert);
    }
  }

  // Match personal lexical ledger entries appearing in snippet
  for (const row of ledger) {
    if (row.lang !== lang) continue;
    const hit =
      snippet.toLowerCase().includes(row.lemma.toLowerCase()) ||
      row.surface_forms.some((sf) =>
        snippet.toLowerCase().includes(sf.toLowerCase())
      );
    if (hit && !syntaxNotes.some((n) => n.includes(`「${row.lemma}」`))) {
      syntaxNotes.push(
        `词库关联「${row.lemma}」：${row.zh_core_gloss}${
          row.spoken_counterpart ? `；口语常见说法：${row.spoken_counterpart}` : ""
        }`
      );
      if (_hasFalseFriendNote(row)) {
        addFf({
          term: row.lemma,
          misleadingZh: "常见直译偏差",
          actualMeaning: row.false_friend_note!,
        });
      }
    }
  }

  if (req.question?.trim()) {
    syntaxNotes.push(
      `针对追问「${req.question.trim()}」：建议先对照书面原句与下方口语改写，体会动词力度与信息重点的差别。`
    );
  }

  if (syntaxNotes.length === 0) {
    if (lang === "ja") {
      syntaxNotes.push(
        `日语结构提示：先定位主题助词（は/が）与句尾谓语，再把中间定语修饰块放回中心词前理解。`
      );
    } else if (lang === "de") {
      syntaxNotes.push(
        `德语结构提示：先找第二位变位动词与句末动词/分词组成的句框，再结合格变化理清主宾关系。`
      );
    } else {
      syntaxNotes.push(
        `句型拆解：先抽出核心主谓宾，再区分状语/定语从句在句子中承担的因果或让步功能。`
      );
    }
  }

  return {
    syntax_notes: syntaxNotes.slice(0, 5),
    written_text: snippet,
    spoken_text: buildSpokenRewrite(snippet, lang, sentence, ledger),
    false_friends: falseFriends,
  };
}

function _hasFalseFriendNote(row: LexicalLedgerRow): boolean {
  return Boolean(row.false_friend_note && row.false_friend_note.trim().length > 0);
}

export function buildLocalTrackB(
  req: TrackBRequest,
  ctx?: TrackBContext
): TrackBResponse {
  const bundle = ctx?.activeBundle ?? null;
  const domain: Domain = req.domain ?? bundle?.domain ?? "finance";
  const pulse = bundle?.executivePulse ?? null;
  const contextSnippet = (req.context_text ?? "").trim();
  const question = req.question.trim();
  const chip = (req.chip_type ?? "").trim();

  const linkedCards = (ctx?.thesisCards ?? []).filter(
    (c) =>
      (bundle && c.source_article_id === bundle.articleId) ||
      (req.dossier_id && c.dossier_id === req.dossier_id)
  );
  const firstCard = linkedCards[0] ?? null;

  const domainLabel =
    domain === "ai"
      ? "AI 与工程架构"
      : domain === "politics"
      ? "公共政策与国际政经"
      : "宏观金融与市场定价";

  const chipAngleMap: Record<string, string> = {
    transmission_path: "关键传导路径与二阶影响",
    macro_assumptions: "隐含宏观前提与约束条件",
    historical_analogy: "历史周期对照与异同点",
    core_innovation: "核心技术突破与效率来源",
    limitations: "适用边界与潜在失效场景",
    engineering_cost: "落地成本与工程部署约束",
    stakeholders: "核心利益相关方与博弈格局",
    fiscal_tradeoff: "财政约束与长期政策权衡",
    counter_view: "主要反方立场与核心质疑",
  };
  const angleLabel = chipAngleMap[chip] || question;

  const anchorSummary =
    pulse?.coreThesis ||
    firstCard?.core_claim ||
    (contextSnippet
      ? `原文焦点「${contextSnippet.slice(0, 72)}${
          contextSnippet.length > 72 ? "…" : ""
        }」`
      : `围绕「${question}」的核心议题`);

  const causalPoints: string[] = [];
  if (pulse?.causalChain && pulse.causalChain.length > 0) {
    causalPoints.push(...pulse.causalChain.slice(0, 3));
  } else if (firstCard?.causal_dominoes && firstCard.causal_dominoes.length > 0) {
    causalPoints.push(...firstCard.causal_dominoes.slice(0, 3));
  } else if (domain === "ai") {
    causalPoints.push(
      "架构瓶颈：长上下文或大规模推理下的显存带宽与计算调度限制",
      "优化机制：通过稀疏筛选、量化或路由策略减少无效计算与数据搬运",
      "业务结果：降低单位推理延迟与算力成本，同时需要守住长尾任务精度"
    );
  } else if (domain === "politics") {
    causalPoints.push(
      "政策动因：产业安全、就业或战略自主目标推动政府出台干预措施",
      "制度约束：财政预算上限、议会博弈与跨国规则限制政策空间",
      "长期外溢：影响区域产业布局，并可能引发盟友或竞争对手的对等回应"
    );
  } else {
    causalPoints.push(
      "触发因素：供需失衡、监管约束或央行政策预期发生边际变化",
      "传导环节：做市商风险承受度与短期融资利率率先重定价",
      "资产影响：跨市场利率曲线与风险资产估值随之调整"
    );
  }

  let steelmanCounter = firstCard?.counter_steelman || "";
  if (!steelmanCounter) {
    if (domain === "ai") {
      steelmanCounter =
        "反方观点：在需要跨多段检索细微事实的复杂推理场景下，稀疏筛选或压缩策略可能误删关键上下文，且工程维护复杂度会抵消部分理论加速收益。";
    } else if (domain === "politics") {
      steelmanCounter =
        "反方观点：单边补贴或行政干预容易扭曲市场竞争并加重长期财政负担；如果缺少能源、人才与审批效率等基础改革，短期补贴难以转化为可持续竞争力。";
    } else {
      steelmanCounter =
        "反方观点：市场波动可能只是季末或单次事件导致的短期技术性扰动；一旦买盘回流或央行流动性工具介入，当前定价偏差可能很快被抹平。";
    }
  }

  const assumptions: string[] =
    domain === "ai"
      ? [
          "假设 1：路由/筛选模块自身的计算开销远小于节省下来的显存读写时间。",
          "假设 2：线上真实业务的查询分布与评测基准保持一致，未出现极端长尾漂移。",
        ]
      : domain === "politics"
      ? [
          "假设 1：执政联盟在预算与立法程序中能够维持足够多数支持。",
          "假设 2：外部贸易伙伴与多边机构不会立即采取对等反制措施。",
        ]
      : [
          "假设 1：资金面或供需冲击具有持续性，而非一次性日历效应。",
          "假设 2：政策当局短期内未出台反向对冲工具截断市场传导。",
        ];

  const mdLines = [
    `### ${domainLabel} · ${angleLabel}`,
    "",
    `**核心判断**：${anchorSummary}`,
    "",
    contextSnippet
      ? `**结合原文**：「${contextSnippet.slice(0, 120)}${
          contextSnippet.length > 120 ? "…" : ""
        }」`
      : "",
    "",
    `**分析要点（回应：${question}）**：`,
    ...causalPoints.map((pt, idx) => `${idx + 1}. ${pt}`),
  ].filter((line, idx, arr) => !(line === "" && arr[idx - 1] === ""));

  return {
    answer_markdown: mdLines.join("\n"),
    causal_points: causalPoints,
    steelman_counter: steelmanCounter,
    assumptions,
  };
}

export async function analyzeTrackACascade(
  req: TrackARequest,
  ctx?: TrackAContext
): Promise<TrackAResponse> {
  // 1. Worker API (only when online and configured)
  if (!ctx?.isOffline && isWorkerReachableConfigured()) {
    try {
      return await api.postTrackA(req);
    } catch {
      // Cascade to BYOK AI or local analyzer
    }
  }

  // 2. Direct BYOK AI (if user configured Gemini / OpenAI key in Settings)
  if (!ctx?.isOffline && isByokAiConfigured()) {
    const lang = resolveLang(req, ctx);
    const aiJson = await callByokAiJson(
      "You are a concise trilingual (EN/JA/DE) language tutor for Chinese readers. Return ONLY valid JSON with keys: syntax_notes (string[]), written_text (string), spoken_text (string), false_friends ({term, misleadingZh, actualMeaning}[]). Write explanations in natural plain Chinese.",
      `Language: ${lang}\nPassage: ${req.selected_text}\nQuestion: ${
        req.question || "拆解句法结构、对比书面语与地道口语，并指出易错词/假朋友。"
      }`
    );
    if (aiJson && Array.isArray(aiJson.syntax_notes) && typeof aiJson.spoken_text === "string") {
      return {
        syntax_notes: aiJson.syntax_notes
          .filter((s): s is string => typeof s === "string" && s.trim().length > 0)
          .slice(0, 6),
        written_text:
          typeof aiJson.written_text === "string" && aiJson.written_text.trim()
            ? aiJson.written_text.trim()
            : req.selected_text,
        spoken_text: aiJson.spoken_text.trim(),
        false_friends: Array.isArray(aiJson.false_friends)
          ? (aiJson.false_friends as FalseFriendAlert[]).filter(
              (f) => f && typeof f.term === "string" && typeof f.actualMeaning === "string"
            )
          : [],
      };
    }
  }

  // 3. Rich On-Device Linguistic Analyzer
  return buildLocalTrackA(req, ctx);
}

export async function analyzeTrackBCascade(
  req: TrackBRequest,
  ctx?: TrackBContext
): Promise<TrackBResponse> {
  // 1. Worker API (only when online and configured)
  if (!ctx?.isOffline && isWorkerReachableConfigured()) {
    try {
      return await api.postTrackB(req);
    } catch {
      // Cascade to BYOK AI or local analyzer
    }
  }

  // 2. Direct BYOK AI (if user configured Gemini / OpenAI key in Settings)
  if (!ctx?.isOffline && isByokAiConfigured()) {
    const aiJson = await callByokAiJson(
      "You are a sharp finance/politics/AI analyst helping a Chinese reader think critically. Return ONLY valid JSON with keys: answer_markdown (string), causal_points (string[]), steelman_counter (string), assumptions (string[]). Use clear, plain Chinese.",
      `Domain: ${req.domain}\nAngle: ${req.chip_type || "general"}\nQuestion: ${
        req.question
      }\nArticle thesis: ${
        ctx?.activeBundle?.executivePulse?.coreThesis || ""
      }\nContext passage: ${req.context_text || ""}`
    );
    if (
      aiJson &&
      typeof aiJson.answer_markdown === "string" &&
      Array.isArray(aiJson.causal_points)
    ) {
      return {
        answer_markdown: aiJson.answer_markdown.trim(),
        causal_points: aiJson.causal_points
          .filter((s): s is string => typeof s === "string" && s.trim().length > 0)
          .slice(0, 5),
        steelman_counter:
          typeof aiJson.steelman_counter === "string"
            ? aiJson.steelman_counter.trim()
            : "",
        assumptions: Array.isArray(aiJson.assumptions)
          ? aiJson.assumptions.filter(
              (s): s is string => typeof s === "string" && s.trim().length > 0
            )
          : [],
      };
    }
  }

  // 3. Rich On-Device Critical Analyzer
  return buildLocalTrackB(req, ctx);
}
