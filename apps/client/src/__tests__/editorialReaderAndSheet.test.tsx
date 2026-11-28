import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LookupWordResponse, StudyBundle } from "@polyglot-intel/contracts";
import {
  MiniAudioPill,
  MiniAudioTopDot,
} from "@/features/commute/MiniAudioPill";
import { ArticleOverviewSheet } from "@/features/reader/ArticleOverviewSheet";
import { EditorialProseReader } from "@/features/reader/EditorialProseReader";
import { FullTranslationView } from "@/features/reader/FullTranslationView";
import { ReadingLayerPill } from "@/features/reader/ReadingLayerPill";
import { WordContextSheet } from "@/features/reader/WordContextSheet";
import {
  getParagraphCohesiveTranslation,
  getSentenceTokens,
  resolveWordFromBundle,
} from "@/features/reader/wordLookupHelper";

function makeV11EnglishBundle(): StudyBundle {
  const s1Text = "Primary dealers pared back their balance sheets ahead of quarter-end.";
  const s2Text = "Overnight repo rates spiked as liquidity tightened across desks.";
  const s3Text = "Analysts noted that dealers still pared risk exposures despite calm CPI prints.";

  return {
    bundleVersion: "1.1",
    articleId: "art-v11-en-01",
    lang: "en",
    renderMode: "FULL_ARTICLE",
    domain: "finance",
    title: "Treasury Repricing and Repo Plumbing",
    titleZh: "美债重估与隔夜回购管道压力",
    fullTranslationZh:
      "季末前夕，一级交易商主动收缩资产负债表，导致隔夜回购利率随之飙升。\n\n分析人士指出，即便通胀数据温和，交易商仍在持续削减风险敞口。",
    sourceMeta: {
      publisher: "Financial Times",
      publishedAt: "2026-11-28T06:00:00Z",
      originalUrl: "https://www.ft.com/example",
      hasLocalPdf: false,
    },
    executivePulse: {
      coreThesis: "季末监管考核驱动一级交易商主动缩表，而非单纯通胀恐慌推高利率。",
      causalChain: [
        "季末资本考核临近，一级交易商收缩资产负债表",
        "隔夜回购资金趋紧，短端与长端收益率同步重估",
      ],
      knownConceptsFolded: ["CPI"],
    },
    audioTrack: {
      r2Key: "users/demo/bundles/art-v11-en-01/narration.opus",
      durationSec: 340,
    },
    articleOverview: {
      summaryZh: "本文剖析季末监管考核如何收紧隔夜回购流动性，并引发美债长端收益率重估。",
      registerAndToneZh: "英美主流财经专栏 · 冷静实证口吻",
      outline: [
        {
          titleZh: "交易商季末缩表与回购跳升",
          pids: ["p1"],
          roleZh: "核心现象与直接导火索",
        },
        {
          titleZh: "风险敞口削减与通胀背离",
          pids: ["p2"],
          roleZh: "市场深度归因",
        },
      ],
      glossary: [
        {
          term: "pared back",
          baseMeaningZh: "削皮、修剪边缘",
          articleTranslationZh: "削减、缩减（持仓规模）",
          noteZh: "财经语境高频动词短语，强调主动温和降杠杆",
        },
        {
          term: "plumbing",
          baseMeaningZh: "管道系统、水管工程",
          articleTranslationZh: "金融底层清算与资金管道",
          noteZh: "金融市场隐喻，指回购与结算基础设施",
        },
      ],
    },
    articleLexicon: {
      pare: {
        lemma: "pare",
        pos: "v.",
        ipaOrReading: "/peər/",
        baseMeanings: ["削去（果皮等）", "逐步削减、修剪"],
        freqBand: "C1",
      },
      dealer: {
        lemma: "dealer",
        pos: "n.",
        ipaOrReading: "/ˈdiːlər/",
        baseMeanings: ["经销商、商贩", "金融交易商、做市商"],
        freqBand: "B2",
      },
      spiked: {
        lemma: "spike",
        pos: "v.",
        ipaOrReading: "/spaɪk/",
        baseMeanings: ["用大钉钉住", "急剧上升、飙升"],
        freqBand: "B2",
      },
      spike: {
        lemma: "spike",
        pos: "v.",
        ipaOrReading: "/spaɪk/",
        baseMeanings: ["用大钉钉住", "急剧上升、飙升"],
        freqBand: "B2",
      },
      desk: {
        lemma: "desk",
        pos: "n.",
        ipaOrReading: "/desk/",
        baseMeanings: ["书桌、办公桌", "（投行/媒体）交易台、业务部门"],
        freqBand: "A2",
      },
    },
    paragraphs: [
      {
        pid: "p1",
        isFoldedL1Concept: true, // Intentionally true to verify NO auto-folding hides original prose!
        foldedSummaryZh: "旧版折叠摘要不应隐藏原文",
        audioStartSec: 0,
        audioEndSec: 18,
        zhTranslation:
          "季末前夕，一级交易商主动缩减资产负债表，随着各交易台流动性收紧，隔夜回购利率急剧飙升。",
        discourseRoleZh: "核心现象",
        inlineAssets: [],
        sentences: [
          {
            sid: "s1",
            audioStartSec: 0,
            audioEndSec: 9,
            rawText: s1Text,
            zhTranslation: "一级交易商在季末前主动削减了资产负债表规模。",
            xray: {
              subjectRanges: [],
              verbRanges: [],
              objectRanges: [],
              dimClauseRanges: [],
              syntaxArcs: [],
            },
            jaDeMorphology: null,
            literalGlossZh: "一级交易商 / 削减了 / 他们的资产负债表 / 在季末之前。",
            discourseNoteZh: "开篇直接点明银行季末降杠杆行为，为下句回购利率跳升铺垫因果。",
            clauseChunks: [
              {
                text: "Primary dealers pared back their balance sheets",
                roleZh: "主句核心（主谓宾）",
                glossZh: "一级交易商主动缩减了自身资产负债表",
              },
              {
                text: "ahead of quarter-end",
                roleZh: "时间状语",
                glossZh: "在季末监管考核时点之前",
              },
            ],
            tokens: [
              { surface: "Primary", lemma: "primary", pos: "adj.", start: 0, end: 7, isPunct: false },
              { surface: "dealers", lemma: "dealer", pos: "n.", start: 8, end: 15, isPunct: false },
              { surface: "pared", lemma: "pare", pos: "v.", start: 16, end: 21, isPunct: false },
              { surface: "back", lemma: "back", pos: "adv.", start: 22, end: 26, isPunct: false },
              { surface: "their", lemma: "their", pos: "pron.", start: 27, end: 32, isPunct: false },
              { surface: "balance", lemma: "balance", pos: "n.", start: 33, end: 40, isPunct: false },
              { surface: "sheets", lemma: "sheet", pos: "n.", start: 41, end: 47, isPunct: false },
              { surface: "ahead", lemma: "ahead", pos: "adv.", start: 48, end: 53, isPunct: false },
              { surface: "of", lemma: "of", pos: "prep.", start: 54, end: 56, isPunct: false },
              { surface: "quarter-end", lemma: "quarter-end", pos: "n.", start: 57, end: 68, isPunct: false },
              { surface: ".", lemma: ".", pos: "punct", start: 68, end: 69, isPunct: true },
            ],
            contextualNotes: [
              {
                id: "cn-pared",
                surface: "pared",
                lemma: "pare",
                isPhrase: false,
                spanStart: 16,
                spanEnd: 21,
                pos: "v.",
                ipaOrReading: "/peərd/",
                contextMeaningZh: "（主动）压降、缩减",
                baseMeaningContrastZh: "本义指「削去果皮」，此处引申为金融机构的审慎降仓",
                nuanceBridgeZh: "比 cut 更温和精准，强调沿边缘逐步压降而非恐慌抛售。",
                grammarRoleZh: "主句谓语动词（过去式）",
                collocation: "pare back balance sheets",
                occurrencePids: ["p1", "p2"],
                isHighlightTarget: true,
                isEphemeral: false,
              },
              {
                id: "cn-pared-back",
                surface: "pared back",
                lemma: "pare back",
                isPhrase: true,
                spanStart: 16,
                spanEnd: 26,
                pos: "phr. v.",
                ipaOrReading: "/peərd bæk/",
                contextMeaningZh: "削减、缩减（仓位与资产负债表）",
                baseMeaningContrastZh: "pare（削皮）+ back（向后回撤）= 逐步缩减至安全边界",
                nuanceBridgeZh: "华尔街研报常用搭配，特指交易商为应付季末监管考核而收紧仓位。",
                grammarRoleZh: "及物动词短语",
                collocation: "pare back balance sheets",
                occurrencePids: ["p1", "p2"],
                isHighlightTarget: true,
                isEphemeral: false,
              },
            ],
            targets: [
              {
                lemma: "pare",
                charRange: [16, 21],
                scaffoldTier: 0,
                inlineGloss: "主动压降",
                mcqChoices: ["主动压降", "迅速扩张"], // Must NEVER pop up on tap!
                etymologyOrTransfer: null,
                falseFriendNote: null,
                triageRole: "IN_CONTEXT_FSRS",
              },
              {
                lemma: "dealer",
                charRange: [8, 15],
                scaffoldTier: 1,
                inlineGloss: "一级交易商",
                mcqChoices: [],
                etymologyOrTransfer: null,
                falseFriendNote: null,
              },
            ],
          },
          {
            sid: "s2",
            audioStartSec: 9,
            audioEndSec: 18,
            rawText: s2Text,
            zhTranslation: "随着各交易台流动性收紧，隔夜回购利率急剧飙升。",
            xray: {
              subjectRanges: [],
              verbRanges: [],
              objectRanges: [],
              dimClauseRanges: [],
              syntaxArcs: [],
            },
            jaDeMorphology: null,
            tokens: [
              { surface: "Overnight", lemma: "overnight", pos: "adj.", start: 0, end: 9, isPunct: false },
              { surface: "repo", lemma: "repo", pos: "n.", start: 10, end: 14, isPunct: false },
              { surface: "rates", lemma: "rate", pos: "n.", start: 15, end: 20, isPunct: false },
              { surface: "spiked", lemma: "spike", pos: "v.", start: 21, end: 27, isPunct: false },
              { surface: "as", lemma: "as", pos: "conj.", start: 28, end: 30, isPunct: false },
              { surface: "liquidity", lemma: "liquidity", pos: "n.", start: 31, end: 40, isPunct: false },
              { surface: "tightened", lemma: "tighten", pos: "v.", start: 41, end: 50, isPunct: false },
              { surface: "across", lemma: "across", pos: "prep.", start: 51, end: 57, isPunct: false },
              { surface: "desks", lemma: "desk", pos: "n.", start: 58, end: 63, isPunct: false },
              { surface: ".", lemma: ".", pos: "punct", start: 63, end: 64, isPunct: true },
            ],
            contextualNotes: [],
            targets: [],
          },
        ],
      },
      {
        pid: "p2",
        isFoldedL1Concept: false,
        foldedSummaryZh: null,
        audioStartSec: 18,
        audioEndSec: 30,
        zhTranslation: "分析人士指出，即便通胀数据平稳，交易商仍在持续削减风险敞口。",
        discourseRoleZh: "市场归因",
        inlineAssets: [],
        sentences: [
          {
            sid: "s3",
            audioStartSec: 18,
            audioEndSec: 30,
            rawText: s3Text,
            zhTranslation: "分析人士指出，即便 CPI 数据温和，交易商依然缩减了风险敞口。",
            xray: {
              subjectRanges: [],
              verbRanges: [],
              objectRanges: [],
              dimClauseRanges: [],
              syntaxArcs: [],
            },
            jaDeMorphology: null,
            contextualNotes: [],
            targets: [],
          },
        ],
      },
    ],
    postReadingLoop: {
      comprehensionChecks: [
        {
          questionZh: "根据本文，隔夜回购利率飙升的直接驱动因素是什么？",
          options: ["季末监管考核导致交易商主动缩表", "CPI 通胀数据大幅超预期"],
          answerIndex: 0,
          explanationZh: "文章明确指出是一级交易商在季末前主动压降资产负债表导致资金趋紧。",
        },
      ],
      shadowingSentenceIds: ["s1"],
      transferPromptZh: "用 pare back 造一句描述企业削减开支的英文句。",
    },
  };
}

function makeJapaneseV11Bundle(): StudyBundle {
  return {
    bundleVersion: "1.1",
    articleId: "art-v11-ja-01",
    lang: "ja",
    renderMode: "FULL_ARTICLE",
    domain: "finance",
    title: "日銀が国債買入を段階的に減額",
    titleZh: "日本央行分阶段缩减国债购买规模",
    sourceMeta: {
      publisher: "日本経済新聞",
      publishedAt: "2026-11-28T05:00:00Z",
      originalUrl: null,
      hasLocalPdf: false,
    },
    executivePulse: {
      coreThesis: "日本央行循序渐进缩减购债，长期利率顺势上行。",
      causalChain: [],
      knownConceptsFolded: [],
    },
    articleLexicon: {
      減額: {
        lemma: "減額",
        pos: "名詞",
        ipaOrReading: "げんがく",
        baseMeanings: ["减少金额", "削减预算或采购额度"],
      },
    },
    paragraphs: [
      {
        pid: "p1",
        isFoldedL1Concept: false,
        foldedSummaryZh: null,
        audioStartSec: 0,
        audioEndSec: 10,
        zhTranslation: "日本央行决定分阶段缩减国债购买金额。",
        inlineAssets: [],
        sentences: [
          {
            sid: "s1",
            audioStartSec: 0,
            audioEndSec: 10,
            rawText: "日銀は国債買入を減額した。",
            zhTranslation: "日本央行缩减了国债购买额度。",
            xray: {
              subjectRanges: [],
              verbRanges: [],
              objectRanges: [],
              dimClauseRanges: [],
              syntaxArcs: [],
            },
            tokens: [
              { surface: "日銀", lemma: "日銀", pos: "名詞", reading: "にちぎん", start: 0, end: 2, isPunct: false },
              { surface: "は", lemma: "は", pos: "助詞", reading: "は", start: 2, end: 3, isPunct: false },
              { surface: "国債", lemma: "国債", pos: "名詞", reading: "こくさい", start: 3, end: 5, isPunct: false },
              { surface: "買入", lemma: "買入", pos: "名詞", reading: "かいいれ", start: 5, end: 7, isPunct: false },
              { surface: "を", lemma: "を", pos: "助詞", reading: "を", start: 7, end: 8, isPunct: false },
              { surface: "減額", lemma: "減額", pos: "名詞", reading: "げんがく", start: 8, end: 10, isPunct: false },
              { surface: "した", lemma: "する", pos: "動詞", reading: "した", start: 10, end: 12, isPunct: false },
              { surface: "。", lemma: "。", pos: "記号", reading: null, start: 12, end: 13, isPunct: true },
            ],
            contextualNotes: [
              {
                id: "cn-ja-1",
                surface: "減額",
                lemma: "減額",
                spanStart: 8,
                spanEnd: 10,
                pos: "名詞・サ変",
                ipaOrReading: "げんがく",
                contextMeaningZh: "（央行）缩减购债规模",
                baseMeaningContrastZh: "日常指一般减价或扣减，央行报道中专指量化紧缩下的购债减额",
                nuanceBridgeZh: "配合「段階的に」体现央行避免债市剧烈震荡的渐进立场。",
              },
            ],
            targets: [],
            jaDeMorphology: {
              bunsetsuTokens: [
                { surface: "減額", reading: "げんがく", gloss: "缩减购债", hideFurigana: false },
              ],
              verbLego: [
                { surface: "減額した", bricks: ["減額", "し", "た"], meaningZh: "进行了缩减（过去式）" },
              ],
            },
          },
        ],
      },
    ],
  };
}

function makeLegacyV10Bundle(): StudyBundle {
  return {
    bundleVersion: "1.0",
    articleId: "art-v10-legacy",
    lang: "de",
    renderMode: "FULL_ARTICLE",
    domain: "politics",
    title: "Haushaltsdisziplin und Subventionspolitik",
    sourceMeta: {
      publisher: "FAZ",
      publishedAt: "2026-11-27T08:00:00Z",
      originalUrl: null,
      hasLocalPdf: false,
    },
    executivePulse: {
      coreThesis: "德国在芯片补贴与债务刹车之间面临现实权衡。",
      causalChain: ["预算空间收紧", "各方展开议会博弈"],
      knownConceptsFolded: [],
    },
    paragraphs: [
      {
        pid: "p1",
        isFoldedL1Concept: false,
        foldedSummaryZh: null,
        audioStartSec: 0,
        audioEndSec: 12,
        inlineAssets: [],
        sentences: [
          {
            sid: "s1",
            audioStartSec: 0,
            audioEndSec: 6,
            rawText: "Die Bundesregierung hat neue Subventionen vorgelegt.",
            zhTranslation: "联邦政府提交了新一轮补贴方案。",
            xray: {
              subjectRanges: [],
              verbRanges: [],
              objectRanges: [],
              dimClauseRanges: [],
              syntaxArcs: [],
            },
            targets: [
              {
                lemma: "Subvention",
                charRange: [29, 41],
                scaffoldTier: 0,
                inlineGloss: "政府产业补贴",
                baseMeaningZh: "补助金、财政补贴",
                mcqChoices: [],
                etymologyOrTransfer: null,
                falseFriendNote: null,
              },
            ],
            jaDeMorphology: {
              compoundSplits: [
                { word: "Bundesregierung", parts: ["Bundes", "Regierung"], meaningZh: "联邦政府" },
              ],
              satzklammerArc: {
                auxRange: [20, 23],
                verbEndRange: [42, 51],
                label: "hat ... vorgelegt（现在完成时动词框）",
              },
            },
          },
          {
            sid: "s2",
            audioStartSec: 6,
            audioEndSec: 12,
            rawText: "Die Debatte bleibt hitzig.",
            zhTranslation: "点击句子下方「译文」获取翻译", // placeholder should be ignored!
            xray: {
              subjectRanges: [],
              verbRanges: [],
              objectRanges: [],
              dimClauseRanges: [],
              syntaxArcs: [],
            },
            targets: [],
            jaDeMorphology: null,
          },
        ],
      },
    ],
  };
}

describe("Editorial Design System CSS, WordLookupHelper, and Unified Reader Core", () => {
  beforeEach(() => {
    delete (window as Window & { __yuduBackHandlers?: Array<() => boolean> })
      .__yuduBackHandlers;
    vi.spyOn(window, "scrollBy").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("defines 4 themes including Sepia, --text-bilingual, multi-lingual prose, familiarity tokens, and Android native safe-area guard in index.css", async () => {
    const fsName = "node:fs";
    const pathName = "node:path";
    const procName = "node:process";
    const fsMod = (await import(/* @vite-ignore */ fsName)) as {
      readFileSync: (p: string, enc: string) => string;
    };
    const pathMod = (await import(/* @vite-ignore */ pathName)) as {
      resolve: (...parts: string[]) => string;
    };
    const procMod = (await import(/* @vite-ignore */ procName)) as {
      cwd: () => string;
    };
    const cssPath = pathMod.resolve(procMod.cwd(), "src", "index.css");
    const css = fsMod.readFileSync(cssPath, "utf-8");
    expect(css).toContain('[data-theme="sepia"]');
    expect(css).toContain("--bg-canvas: #F2E7D3");
    expect(css).toContain("--bg-surface: #F8F0E0");
    expect(css).toContain("--text-primary: #2B2318");
    expect(css).toContain("--text-bilingual: #6E5F4B");
    expect(css).toContain("--sem-learn-ink: #9C4E0A");
    expect(css).toContain("--sem-lang-ink: #234B82");

    expect(css).toContain("--text-bilingual: #635C52");
    expect(css).toContain("--text-bilingual: #5A5A62");
    expect(css).toContain("--text-bilingual: #999388");

    expect(css).toContain("hyphenate-limit-chars: 8 3 3");
    expect(css).toContain("line-height: 2.25");
    expect(css).toContain("line-break: strict");
    expect(css).toContain(".prose-bilingual-zh");
    expect(css).toContain(".tok-unknown");
    expect(css).toContain(".tok-learning");
    expect(css).toContain(".tok-mastered");
    expect(css).toContain(".tok-selected");
    expect(css).toContain(".sent-audio-active");
    expect(css).toContain('html[data-platform="android-native"] .safe-top');
    expect(css).toContain('html[data-platform="android-native"] .safe-bottom');
  });

  it("wordLookupHelper resolves v1.1 tokens, phrases, occurrences, and legacy v1.0 fallbacks cleanly", () => {
    const bundle = makeV11EnglishBundle();
    const s1 = bundle.paragraphs[0].sentences[0];
    const tokens = getSentenceTokens(s1, "en");
    // Exact lossless reconstruction of rawText
    expect(tokens.map((t) => t.surface).join("")).toBe(s1.rawText);

    const paredIdx = tokens.findIndex((t) => t.surface === "pared");
    const backIdx = tokens.findIndex((t) => t.surface === "back");
    expect(paredIdx).toBeGreaterThan(0);
    expect(backIdx).toBeGreaterThan(paredIdx);

    const single = resolveWordFromBundle({
      bundle,
      paragraphId: "p1",
      sentenceId: "s1",
      tokenStartIdx: paredIdx,
    });
    expect(single).not.toBeNull();
    expect(single?.surface).toBe("pared");
    expect(single?.lemma).toBe("pare");
    expect(single?.isPhrase).toBe(false);
    expect(single?.contextMeaningZh).toContain("压降");
    expect(single?.baseMeanings).toContain("削去（果皮等）");
    expect(single?.occurrencePids).toEqual(["p1", "p2"]);
    expect(single?.occurrences.length).toBeGreaterThanOrEqual(2);

    const phrase = resolveWordFromBundle({
      bundle,
      paragraphId: "p1",
      sentenceId: "s1",
      tokenStartIdx: paredIdx,
      tokenEndIdx: backIdx,
    });
    expect(phrase?.surface).toBe("pared back");
    expect(phrase?.isPhrase).toBe(true);
    expect(phrase?.contextMeaningZh).toContain("削减");

    // Legacy v1.0 cohesive translation skips placeholder sentence translations
    const legacy = makeLegacyV10Bundle();
    expect(getParagraphCohesiveTranslation(legacy.paragraphs[0])).toBe(
      "联邦政府提交了新一轮补贴方案。"
    );
    const legacyTokens = getSentenceTokens(legacy.paragraphs[0].sentences[0], "de");
    expect(legacyTokens.map((t) => t.surface).join("")).toBe(
      legacy.paragraphs[0].sentences[0].rawText
    );
  });

  it("renders continuous <p> prose with zero SentenceCard clutter, no forced auto-folding, and switches across L0/L1/L1+/L2 layers", () => {
    const bundle = makeV11EnglishBundle();
    render(
      <EditorialProseReader
        bundle={bundle}
        familiarityByLemma={{ pare: "unknown", dealer: "learning", desk: "mastered" }}
      />
    );

    // Continuous <p> rendering even when isFoldedL1Concept === true
    const p1 = screen.getByTestId("editorial-p-p1");
    expect(p1.tagName).toBe("P");
    expect(p1.textContent).toContain("Primary dealers pared back their balance sheets");
    expect(p1.textContent).toContain("Overnight repo rates spiked");

    // Zero manual per-paragraph "标记已读" buttons
    expect(screen.queryByText(/标记已读/)).not.toBeInTheDocument();

    // Subtle familiarity underline classes
    const paredSpan = within(p1).getByText("pared");
    expect(paredSpan).toHaveClass("tok-unknown");
    const dealersSpan = within(p1).getByText("dealers");
    expect(dealersSpan).toHaveClass("tok-learning");
    const desksSpan = within(p1).getByText("desks");
    expect(desksSpan).toHaveClass("tok-mastered");

    // L0 immersion: bilingual paragraph blocks hidden
    expect(screen.queryByTestId("para-bilingual-p1")).not.toBeInTheDocument();

    // Switch to L1 bilingual -> cohesive paragraph translation renders directly below <p>
    // Verify Scroll Anchor Preservation locks topmost visible [data-pid] viewport Y offset
    const scrollBySpy = vi.spyOn(window, "scrollBy").mockImplementation(() => {});
    const p1Container = screen.getByTestId("editorial-para-p1");
    let callCount = 0;
    vi.spyOn(p1Container, "getBoundingClientRect").mockImplementation(() => {
      callCount += 1;
      // First call captures pre-switch anchor at top=120; post-switch layout shifts it to 180 (+60px)
      const top = callCount <= 1 ? 120 : 180;
      return {
        top,
        bottom: top + 200,
        left: 0,
        right: 360,
        width: 360,
        height: 200,
        x: 0,
        y: top,
        toJSON: () => ({}),
      };
    });

    fireEvent.click(screen.getByTestId("layer-tab-bilingual"));
    expect(scrollBySpy).toHaveBeenCalledWith(0, 60);
    expect(screen.getByTestId("para-bilingual-p1")).toHaveTextContent(
      "季末前夕，一级交易商主动缩减资产负债表"
    );
    expect(screen.getByTestId("para-bilingual-p2")).toHaveTextContent(
      "分析人士指出，即便通胀数据平稳"
    );

    // Switch to L1+ full_zh -> renders FullTranslationView and jumps back to exact data-pid
    fireEvent.click(screen.getByTestId("layer-tab-full_zh"));
    expect(screen.getByTestId("full-translation-view")).toBeInTheDocument();
    expect(screen.getByText("美债重估与隔夜回购管道压力")).toBeInTheDocument();

    // Toggle [导读·脉络] tab inside FullTranslationView
    fireEvent.click(screen.getByTestId("full-zh-tab-overview"));
    expect(screen.getByTestId("full-zh-overview-panel")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("full-zh-tab-translation"));

    // Jump back to p2
    fireEvent.click(screen.getByTestId("jump-to-orig-p2"));
    expect(screen.queryByTestId("full-translation-view")).not.toBeInTheDocument();
    expect(screen.getByTestId("editorial-para-p2")).toHaveClass("para-jump-flash");

    // Switch to L2 deep -> calm by default (breakdown collapsed), shows expand chip
    fireEvent.click(screen.getByTestId("layer-tab-deep"));
    expect(screen.queryByTestId("sentence-breakdown-s1")).not.toBeInTheDocument();
    expect(screen.getByTestId("deep-expand-chip-s1")).toBeInTheDocument();
  });

  it("opens non-blocking WordContextSheet via delegated click with separated Context & Core Dictionary blocks, zero MCQ popup, live phrase expansion, and in-place word switching", async () => {
    const bundle = makeV11EnglishBundle();
    const onSpeakText = vi.fn();
    const onAddToReview = vi.fn();
    const onMarkMastered = vi.fn();
    const onSaveCollocation = vi.fn();
    const onLookupWordOnline = vi.fn(
      async (): Promise<LookupWordResponse> => ({
        surface: "spiked",
        lemma: "spike",
        pos: "v.",
        ipaOrReading: "/spaɪkt/",
        contextMeaningZh: "（利率）短时急剧飙升",
        baseMeanings: ["用大钉钉住", "急剧上升、飙升"],
        baseMeaningContrastZh: "本义指尖钉，此处形象描绘利率曲线瞬间拉出尖峰",
        nuanceBridgeZh: "突出回购市场流动性骤紧导致的瞬时跳升。",
        source: "llm",
      })
    );

    render(
      <EditorialProseReader
        bundle={bundle}
        isOnline={true}
        onSpeakText={onSpeakText}
        onAddToReview={onAddToReview}
        onMarkMastered={onMarkMastered}
        onSaveCollocation={onSaveCollocation}
        onLookupWordOnline={onLookupWordOnline}
      />
    );

    // 1. Tap "pared" in p1 via single delegated article listener
    const p1 = screen.getByTestId("editorial-p-p1");
    fireEvent.click(within(p1).getByText("pared"));

    // Sheet opens, ReadingLayerPill auto-hides (no double bottom bars!)
    const sheet = screen.getByTestId("word-context-sheet");
    expect(sheet).toBeInTheDocument();
    expect(screen.queryByTestId("reading-layer-pill")).not.toBeInTheDocument();

    // Zero forced MCQ distractor popup on word tap!
    expect(screen.queryByText("迅速扩张")).not.toBeInTheDocument();

    // Header shows surface + inflected lemma
    expect(screen.getByTestId("word-sheet-surface")).toHaveTextContent("pared");
    expect(screen.getByTestId("word-sheet-lemma")).toHaveTextContent("← pare");

    // Primary block: ✦ 本文语境义
    const ctxBlock = screen.getByTestId("word-sheet-context-block");
    expect(within(ctxBlock).getByText("本文语境义")).toBeInTheDocument();
    expect(within(ctxBlock).getByTestId("word-sheet-context-meaning")).toHaveTextContent(
      "（主动）压降、缩减"
    );
    expect(within(ctxBlock).getByTestId("word-sheet-collocation")).toHaveTextContent(
      "pare back balance sheets"
    );

    // Secondary block: 📖 基础词典义 (clearly separated!)
    const baseBlock = screen.getByTestId("word-sheet-base-block");
    expect(within(baseBlock).getByText("基础词典义")).toBeInTheDocument();
    expect(within(baseBlock).getByText("削去（果皮等）")).toBeInTheDocument();
    expect(within(baseBlock).getByTestId("word-sheet-contrast")).toHaveTextContent(
      "本义指「削去果皮」"
    );

    // 2. Phrase expansion [扩选 →] expands "pared" -> "pared back"
    fireEvent.click(screen.getByTestId("word-sheet-expand-right"));
    expect(screen.getByTestId("word-sheet-surface")).toHaveTextContent("pared back");
    expect(within(sheet).getByText("词组")).toBeInTheDocument();
    expect(screen.getByTestId("word-sheet-context-meaning")).toHaveTextContent(
      "削减、缩减（仓位与资产负债表）"
    );

    // Expand left [← 扩选] grabs "dealers"
    fireEvent.click(screen.getByTestId("word-sheet-expand-left"));
    expect(screen.getByTestId("word-sheet-surface")).toHaveTextContent(
      "dealers pared back"
    );

    // Action bar callbacks
    fireEvent.click(screen.getByTestId("word-sheet-speak-btn"));
    expect(onSpeakText).toHaveBeenCalledWith("dealers pared back", "en");
    fireEvent.click(screen.getByTestId("word-sheet-review-btn"));
    expect(onAddToReview).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId("word-sheet-master-btn"));
    expect(onMarkMastered).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId("word-sheet-collocation-btn"));
    expect(onSaveCollocation).toHaveBeenCalledTimes(1);

    // 3. Non-blocking in-place refresh: tap another word ("spiked") directly in prose
    fireEvent.click(screen.getByText("spiked"));
    expect(screen.getByTestId("word-sheet-surface")).toHaveTextContent("spiked");
    expect(screen.getByTestId("word-sheet-base-block")).toHaveTextContent("急剧上升、飙升");

    // Online context fetch when offline context meaning is missing
    const fetchBtn = screen.getByTestId("word-sheet-fetch-online-btn");
    fireEvent.click(fetchBtn);
    expect(onLookupWordOnline).toHaveBeenCalledTimes(1);
    await waitFor(() => {
      expect(screen.getByTestId("word-sheet-context-meaning")).toHaveTextContent(
        "（利率）短时急剧飙升"
      );
    });

    // 4. Android hardware back closes WordContextSheet via window.__yuduBackHandlers
    const backStack = (
      window as Window & { __yuduBackHandlers?: Array<() => boolean> }
    ).__yuduBackHandlers;
    expect(Array.isArray(backStack)).toBe(true);
    expect(backStack && backStack.length).toBeGreaterThan(0);

    act(() => {
      const handled = backStack![backStack!.length - 1]();
      expect(handled).toBe(true);
    });
    expect(screen.queryByTestId("word-context-sheet")).not.toBeInTheDocument();
    expect(screen.getByTestId("reading-layer-pill")).toBeInTheDocument();
  });

  it("expands L2 clauseChunks via [拆解本句] and NEVER collapses manually expanded sentences on scroll", () => {
    const bundle = makeV11EnglishBundle();
    render(<EditorialProseReader bundle={bundle} />);

    // Tap word in p1 -> click [拆解本句]
    fireEvent.click(within(screen.getByTestId("editorial-p-p1")).getByText("pared"));
    fireEvent.click(screen.getByTestId("word-sheet-deconstruct-btn"));

    // Sheet closes and inline breakdown expands with clauseChunks, literalGlossZh, discourseNoteZh
    expect(screen.queryByTestId("word-context-sheet")).not.toBeInTheDocument();
    const breakdown = screen.getByTestId("sentence-breakdown-s1");
    expect(breakdown).toBeInTheDocument();
    expect(within(breakdown).getByTestId("sentence-literal-s1")).toHaveTextContent(
      "一级交易商 / 削减了 / 他们的资产负债表"
    );
    expect(within(breakdown).getByTestId("sentence-chunks-s1")).toHaveTextContent(
      "主句核心（主谓宾）"
    );
    expect(within(breakdown).getByTestId("sentence-chunks-s1")).toHaveTextContent(
      "时间状语"
    );
    expect(within(breakdown).getByTestId("sentence-discourse-s1")).toHaveTextContent(
      "开篇直接点明银行季末降杠杆行为"
    );

    // Simulate downward scroll > 48px (hides top header) and upward scroll > 24px (reveals top header)
    Object.defineProperty(window, "scrollY", { value: 120, writable: true, configurable: true });
    fireEvent.scroll(window);
    expect(screen.getByTestId("editorial-top-header")).toHaveAttribute(
      "data-hidden",
      "true"
    );

    Object.defineProperty(window, "scrollY", { value: 60, writable: true, configurable: true });
    fireEvent.scroll(window);
    expect(screen.getByTestId("editorial-top-header")).toHaveAttribute(
      "data-hidden",
      "false"
    );

    // Expanded sentence breakdown MUST still be open after scrolling!
    expect(screen.getByTestId("sentence-breakdown-s1")).toBeInTheDocument();
  });

  it("renders Japanese <ruby>/<rt> furigana and resolves delegated tap inside <ruby> accurately", () => {
    const jaBundle = makeJapaneseV11Bundle();
    render(<EditorialProseReader bundle={jaBundle} furiganaMode="show" />);

    const article = screen.getByTestId("editorial-article");
    expect(article).toHaveAttribute("lang", "ja");

    const rubyEl = article.querySelector("ruby");
    expect(rubyEl).not.toBeNull();
    expect(article.textContent).toContain("げんがく");

    // Clicking inside the kanji token (bubbling from <ruby>) opens WordContextSheet
    fireEvent.click(screen.getByText("減額"));
    expect(screen.getByTestId("word-context-sheet")).toBeInTheDocument();
    expect(screen.getByTestId("word-sheet-ipa")).toHaveTextContent("げんがく");
    expect(screen.getByTestId("word-sheet-context-meaning")).toHaveTextContent(
      "缩减购债规模"
    );
  });

  it("renders ArticleOverviewSheet with summary, register/tone, jumpable outline, glossary, and on-demand comprehension check", () => {
    const bundle = makeV11EnglishBundle();
    const onJumpToParagraph = vi.fn();
    const onClose = vi.fn();

    render(
      <ArticleOverviewSheet
        open={true}
        onClose={onClose}
        bundle={bundle}
        onJumpToParagraph={onJumpToParagraph}
      />
    );

    expect(screen.getByTestId("article-overview-sheet")).toBeInTheDocument();
    expect(screen.getByTestId("overview-summary-text")).toHaveTextContent(
      "剖析季末监管考核如何收紧隔夜回购流动性"
    );
    expect(screen.getByTestId("overview-register-tone")).toHaveTextContent(
      "英美主流财经专栏"
    );
    expect(screen.getByTestId("overview-glossary-section")).toHaveTextContent(
      "金融底层清算与资金管道"
    );

    // Optional comprehension check is collapsed by default
    expect(
      screen.queryByTestId("overview-comprehension-panel")
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId("overview-comprehension-toggle"));
    expect(
      screen.getByTestId("overview-comprehension-panel")
    ).toBeInTheDocument();

    // Jump-to-paragraph outline button calls callback & closes sheet
    fireEvent.click(screen.getByTestId("overview-outline-jump-p2"));
    expect(onJumpToParagraph).toHaveBeenCalledWith("p2");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("renders MiniAudioPill with strictly 4 collapsed controls, A-B loop callback, speed cycle, expanded sheet, and non-colliding MiniAudioTopDot", () => {
    const onTogglePlay = vi.fn();
    const onSeek = vi.fn();
    const onPlaybackRateChange = vi.fn();
    const onToggleAbLoop = vi.fn();
    const onOpenBlindMode = vi.fn();
    const onFlagSentence = vi.fn();
    const onToggleVoiceMemo = vi.fn();
    const onPrevSentence = vi.fn();
    const onNextSentence = vi.fn();

    const { rerender } = render(
      <MiniAudioPill
        visible={true}
        isPlaying={true}
        positionSec={72}
        durationSec={340}
        playbackRate={1.0}
        activeSentenceIndex={3}
        totalSentences={12}
        isAbLoopActive={false}
        onTogglePlay={onTogglePlay}
        onSeek={onSeek}
        onPlaybackRateChange={onPlaybackRateChange}
        onToggleAbLoop={onToggleAbLoop}
        onOpenBlindMode={onOpenBlindMode}
        onFlagSentence={onFlagSentence}
        onToggleVoiceMemo={onToggleVoiceMemo}
        onPrevSentence={onPrevSentence}
        onNextSentence={onNextSentence}
      />
    );

    const pill = screen.getByTestId("mini-audio-pill");
    // Exactly 4 interactive buttons in collapsed 52dp pill
    expect(within(pill).getAllByRole("button")).toHaveLength(4);
    expect(screen.getByTestId("mini-audio-progress-trigger")).toHaveTextContent(
      "S04"
    );
    expect(screen.getByTestId("mini-audio-progress-trigger")).toHaveTextContent(
      "01:12/05:40"
    );

    // Control 1: Play/Pause
    fireEvent.click(screen.getByTestId("mini-audio-play-btn"));
    expect(onTogglePlay).toHaveBeenCalledTimes(1);

    // Control 3: Speed cycle (1.0 -> 1.2)
    fireEvent.click(screen.getByTestId("mini-audio-speed-btn"));
    expect(onPlaybackRateChange).toHaveBeenCalledWith(1.2);

    // Control 4: A-B single-sentence loop callback
    const loopBtn = screen.getByTestId("mini-audio-ab-loop-btn");
    expect(loopBtn).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(loopBtn);
    expect(onToggleAbLoop).toHaveBeenCalledTimes(1);

    // Control 2: Click progress indicator -> opens Expanded Audio Control Sheet
    fireEvent.click(screen.getByTestId("mini-audio-progress-trigger"));
    expect(screen.getByTestId("mini-audio-expanded-sheet")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("mini-audio-prev-sent"));
    expect(onPrevSentence).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId("mini-audio-next-sent"));
    expect(onNextSentence).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId("mini-audio-flag-btn"));
    expect(onFlagSentence).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId("mini-audio-voice-memo-btn"));
    expect(onToggleVoiceMemo).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId("mini-audio-blind-mode-btn"));
    expect(onOpenBlindMode).toHaveBeenCalledTimes(1);

    // When hiddenBySheet=true, bottom pill hides cleanly so WordContextSheet never collides
    rerender(
      <MiniAudioPill
        visible={true}
        hiddenBySheet={true}
        isPlaying={true}
        positionSec={72}
        durationSec={340}
        playbackRate={1.0}
        isAbLoopActive={true}
        onTogglePlay={onTogglePlay}
        onSeek={onSeek}
        onPlaybackRateChange={onPlaybackRateChange}
        onToggleAbLoop={onToggleAbLoop}
      />
    );
    expect(screen.queryByTestId("mini-audio-pill")).not.toBeInTheDocument();
  });

  it("never collides bottom bars in EditorialProseReader: WordContextSheet replaces MiniAudioPill and reveals MiniAudioTopDot in header", () => {
    const bundle = makeV11EnglishBundle();
    const onTogglePlay = vi.fn();

    render(
      <EditorialProseReader
        bundle={bundle}
        audioDockOpen={true}
        audio={{
          isPlaying: true,
          positionSec: 5,
          durationSec: 340,
          playbackRate: 1.0,
          activeParagraphId: "p1",
          activeSentenceId: "s1",
          isAbLoopActive: false,
          onTogglePlay,
          onSeek: vi.fn(),
          onPlaybackRateChange: vi.fn(),
          onToggleAbLoop: vi.fn(),
        }}
      />
    );

    // Audio dock open -> MiniAudioPill visible, ReadingLayerPill hidden, active sentence highlighted
    expect(screen.getByTestId("mini-audio-pill")).toBeInTheDocument();
    expect(screen.queryByTestId("reading-layer-pill")).not.toBeInTheDocument();
    expect(
      screen.getByTestId("editorial-p-p1").querySelector('[data-sid="s1"]')
    ).toHaveClass("sent-audio-active");

    // Tap word in p1 -> WordContextSheet takes bottom focus, MiniAudioPill hides, MiniAudioTopDot shows in top header!
    fireEvent.click(within(screen.getByTestId("editorial-p-p1")).getByText("pared"));
    expect(screen.getByTestId("word-context-sheet")).toBeInTheDocument();
    expect(screen.queryByTestId("mini-audio-pill")).not.toBeInTheDocument();
    expect(screen.queryByTestId("reading-layer-pill")).not.toBeInTheDocument();

    const topDot = screen.getByTestId("mini-audio-top-dot");
    expect(topDot).toBeInTheDocument();
    fireEvent.click(topDot);
    expect(onTogglePlay).toHaveBeenCalledTimes(1);
  });

  it("standalone components (ReadingLayerPill, FullTranslationView, WordContextSheet, MiniAudioTopDot) render cleanly with minimal props", () => {
    const bundle = makeV11EnglishBundle();
    const onLayer = vi.fn();
    const onAudio = vi.fn();
    render(
      <>
        <ReadingLayerPill
          activeLayer="immersion"
          onLayerChange={onLayer}
          onToggleAudio={onAudio}
        />
        <MiniAudioTopDot isPlaying={false} onTogglePlay={onAudio} />
        <FullTranslationView bundle={bundle} onJumpToParagraph={vi.fn()} />
        <WordContextSheet
          open={false}
          entry={null}
          lang="en"
          onClose={vi.fn()}
        />
      </>
    );

    fireEvent.click(screen.getByTestId("layer-pill-audio-btn"));
    expect(onAudio).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("mini-audio-top-dot")).toBeInTheDocument();
    expect(screen.getByTestId("full-translation-view")).toBeInTheDocument();
    expect(screen.queryByTestId("word-context-sheet")).not.toBeInTheDocument();
  });

  it("handles legacy v1.0 German bundle cleanly (fallback tokenization, compoundSplits, satzklammerArc, and placeholder-free bilingual join)", () => {
    const legacy = makeLegacyV10Bundle();
    render(<EditorialProseReader bundle={legacy} defaultLayer="deep" />);

    const article = screen.getByTestId("editorial-article");
    expect(article).toHaveAttribute("lang", "de");

    // Expand s1 in L2 deep mode -> shows German compoundSplits & satzklammerArc
    fireEvent.click(screen.getByTestId("deep-expand-chip-s1"));
    const breakdown = screen.getByTestId("sentence-breakdown-s1");
    expect(breakdown).toHaveTextContent("Bundes + Regierung");
    expect(breakdown).toHaveTextContent("hat ... vorgelegt");

    // Tap Subventionen -> resolves StudyTarget inlineGloss & baseMeaningZh cleanly
    fireEvent.click(within(screen.getByTestId("editorial-p-p1")).getByText("Subventionen"));
    expect(screen.getByTestId("word-sheet-context-meaning")).toHaveTextContent("政府产业补贴");
    expect(screen.getByTestId("word-sheet-base-block")).toHaveTextContent("补助金、财政补贴");
  });

  it("does not double-toggle A-B loop when MiniAudioPill has controlled onListeningModeChange", () => {
    const onListeningModeChange = vi.fn();
    const onToggleAbLoop = vi.fn();

    const { rerender, unmount } = render(
      <MiniAudioPill
        visible={true}
        isPlaying={true}
        positionSec={10}
        durationSec={120}
        playbackRate={1.0}
        isAbLoopActive={false}
        listeningMode="continuous"
        onTogglePlay={vi.fn()}
        onSeek={vi.fn()}
        onPlaybackRateChange={vi.fn()}
        onToggleAbLoop={onToggleAbLoop}
        onListeningModeChange={onListeningModeChange}
      />
    );

    // Controlled mode: clicking 单句循环 calls onListeningModeChange ONCE and NEVER also calls onToggleAbLoop
    fireEvent.click(screen.getByTestId("mini-audio-progress-trigger"));
    fireEvent.click(screen.getByTestId("mini-audio-mode-sentence_loop"));
    expect(onListeningModeChange).toHaveBeenCalledTimes(1);
    expect(onListeningModeChange).toHaveBeenCalledWith("sentence_loop");
    expect(onToggleAbLoop).not.toHaveBeenCalled();

    // Switching back to 连播 also delegates solely to onListeningModeChange
    rerender(
      <MiniAudioPill
        visible={true}
        isPlaying={true}
        positionSec={10}
        durationSec={120}
        playbackRate={1.0}
        isAbLoopActive={true}
        listeningMode="sentence_loop"
        onTogglePlay={vi.fn()}
        onSeek={vi.fn()}
        onPlaybackRateChange={vi.fn()}
        onToggleAbLoop={onToggleAbLoop}
        onListeningModeChange={onListeningModeChange}
      />
    );
    fireEvent.click(screen.getByTestId("mini-audio-mode-continuous"));
    expect(onListeningModeChange).toHaveBeenCalledTimes(2);
    expect(onListeningModeChange).toHaveBeenLastCalledWith("continuous");
    expect(onToggleAbLoop).not.toHaveBeenCalled();
    unmount();

    // Uncontrolled mode (no onListeningModeChange): still bridges onToggleAbLoop once
    const uncontrolledToggle = vi.fn();
    render(
      <MiniAudioPill
        visible={true}
        isPlaying={true}
        positionSec={10}
        durationSec={120}
        playbackRate={1.0}
        isAbLoopActive={false}
        onTogglePlay={vi.fn()}
        onSeek={vi.fn()}
        onPlaybackRateChange={vi.fn()}
        onToggleAbLoop={uncontrolledToggle}
      />
    );
    fireEvent.click(screen.getByTestId("mini-audio-progress-trigger"));
    fireEvent.click(screen.getByTestId("mini-audio-mode-sentence_loop"));
    expect(uncontrolledToggle).toHaveBeenCalledTimes(1);
  });
});
