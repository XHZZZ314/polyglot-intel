import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_USER_ID,
  type DossierRow,
  type ThesisCardRow,
} from "@polyglot-intel/contracts";
import {
  buildDossierMarkdown,
  exportDossierMarkdown,
  sanitizeDossierSlug,
  sanitizeYamlScalar,
} from "@/lib/markdownExporter";
import { SEED_ARTICLES, SEED_DOSSIERS, SEED_THESIS_CARDS } from "@/lib/seedData";

describe("markdownExporter (F19)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("generates bidirectional [[wikilink]] Markdown with frontmatter, source anchors, dominoes, steelman, and foreign expressions", () => {
    const dossier = SEED_DOSSIERS[0];
    const cards = SEED_THESIS_CARDS.filter((c) => c.dossier_id === dossier.id);

    const md = buildDossierMarkdown(dossier, cards, {
      [SEED_ARTICLES[0].id]: SEED_ARTICLES[0],
    });

    expect(md).toContain("---\ntitle: ");
    expect(md).toContain(`slug: ${dossier.slug}`);
    expect(md).toContain(`[[${dossier.slug}]]`);
    expect(md).toContain(
      `[[${SEED_ARTICLES[0].id}#p1]] (${SEED_ARTICLES[0].title})`
    );
    expect(md).toContain("  - -> 财政部持续发行长端附息国债");
    expect(md).toContain("- Counter Steelman:");
    expect(md).toContain("[[wider tail]], [[balance-sheet risk]], [[overnight repo]]");
  });

  it("coerces null fields safely without emitting 'null' strings", () => {
    const dossier: DossierRow = {
      id: "d-empty",
      user_id: DEFAULT_USER_ID,
      slug: "empty-fields-dossier",
      title: "Empty Fields Dossier",
      domain: "ai",
      evolving_synthesis: null,
      updated_at: null,
    };
    const card: ThesisCardRow = {
      id: "c-empty",
      user_id: DEFAULT_USER_ID,
      dossier_id: "d-empty",
      source_article_id: null,
      paragraph_anchor: null,
      core_claim: "Minimal Claim",
      causal_dominoes: [],
      counter_steelman: null,
      key_foreign_expressions: [],
      fsrs_stability: 1.0,
      next_review_at: null,
      fsrs_card_raw: {},
      exported_md_at: null,
      created_at: null,
    };

    const md = buildDossierMarkdown(dossier, [card]);

    expect(md).toContain("[[empty-fields-dossier]]");
    expect(md).toContain("[[article#p1]]");
    expect(md).not.toContain("Counter Steelman:");
    expect(md).not.toContain("Key Foreign Expressions:");
    expect(md).not.toMatch(/\bnull\b/);
  });

  it("filters out null and empty entries in causal_dominoes and key_foreign_expressions", () => {
    const dossier = SEED_DOSSIERS[0];
    const card: ThesisCardRow = {
      ...SEED_THESIS_CARDS[0],
      causal_dominoes: [
        "Domino 1",
        null as unknown as string,
        "   ",
        "Domino 2",
      ],
      key_foreign_expressions: [
        "wider tail",
        null as unknown as string,
        "",
        "repo",
      ],
    };

    const md = buildDossierMarkdown(dossier, [card]);
    expect(md).toContain("  - -> Domino 1");
    expect(md).toContain("  - -> Domino 2");
    expect(md).toContain("[[wider tail]], [[repo]]");
    expect(md).not.toMatch(/\bnull\b/);
  });

  it("prefers server export endpoint when online and falls back to client .md Blob download with deferred revokeObjectURL", async () => {
    vi.useFakeTimers();
    try {
      const dossier = SEED_DOSSIERS[0];
      const cards = [SEED_THESIS_CARDS[0]];

      const serverRes = await exportDossierMarkdown(dossier, cards, {
        apiExport: async () => ({
          file_path: `d:\\多学习\\vault_export\\${dossier.slug}.md`,
          markdown: "# Server Export",
          exported_md_at: "2026-11-26T12:00:00Z",
        }),
      });
      expect(serverRes.mode).toBe("server");
      expect(serverRes.markdown).toBe("# Server Export");

      const clickSpy = vi
        .spyOn(HTMLAnchorElement.prototype, "click")
        .mockImplementation(() => {});
      const createUrlSpy = vi.spyOn(URL, "createObjectURL");
      const revokeUrlSpy = vi.spyOn(URL, "revokeObjectURL");

      const fallbackRes = await exportDossierMarkdown(dossier, cards, {
        apiExport: async () => {
          throw new Error("Worker offline");
        },
      });

      expect(fallbackRes.mode).toBe("offline_download");
      expect(fallbackRes.file_path).toBe(`vault_export/${dossier.slug}.md`);
      expect(fallbackRes.markdown).toContain(`[[${dossier.slug}]]`);
      expect(createUrlSpy).toHaveBeenCalledTimes(1);
      expect(clickSpy).toHaveBeenCalledTimes(1);
      expect(revokeUrlSpy).not.toHaveBeenCalled();

      vi.advanceTimersByTime(1000);
      expect(revokeUrlSpy).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("sanitizes adversarial traversal, reserved, control, and dot slugs strictly inside vault_export/*.md", async () => {
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => {});

    const adversarialCases = [
      { input: "../../escape", expected: "escape" },
      { input: "../vault_pwn", expected: "vault_pwn" },
      { input: "sub/../../escape", expected: "sub-escape" },
      { input: "..\\..\\etc\\passwd", expected: "etc-passwd" },
      { input: ".hidden", expected: "hidden" },
      { input: "..", expected: "dossier" },
      { input: ".", expected: "dossier" },
      { input: "", expected: "dossier" },
      { input: "CON", expected: "dossier-con" },
      { input: "lpt1", expected: "dossier-lpt1" },
      { input: "foo\x00bar", expected: "foobar" },
      { input: "line1\nslug: evil", expected: "line1slug-evil" },
    ];

    for (const { input, expected } of adversarialCases) {
      const sanitized = sanitizeDossierSlug(input);
      expect(sanitized).toBe(expected);

      const dossier: DossierRow = {
        id: "d-adv",
        user_id: DEFAULT_USER_ID,
        slug: input,
        title: "Traversal Probe",
        domain: "finance",
        evolving_synthesis: null,
        updated_at: null,
      };

      const res = await exportDossierMarkdown(dossier, [], { isOffline: true });
      expect(res.file_path).toMatch(/^vault_export\/[^/\\.]+\.md$/);
      expect(res.file_path).not.toContain("..");
      expect(res.file_path).toBe(`vault_export/${expected}.md`);
      expect(res.markdown).toContain(`slug: ${expected}\n`);
      expect(res.markdown).toContain(`[[${expected}]]`);
      expect(res.markdown).not.toContain("slug: evil");
    }

    // Caps overly long slugs at <= 96 chars while preserving valid ASCII & CJK slugs
    const longSlug = "a".repeat(140);
    expect(sanitizeDossierSlug(longSlug).length).toBeLessThanOrEqual(96);
    expect(sanitizeDossierSlug("us-treasury-liquidity-plumbing")).toBe(
      "us-treasury-liquidity-plumbing"
    );
    expect(sanitizeDossierSlug("macro_rates-2026")).toBe("macro_rates-2026");
    expect(sanitizeDossierSlug("日银加息_2026")).toBe("日银加息_2026");
    expect(clickSpy).toHaveBeenCalledTimes(adversarialCases.length);
  });

  it("prevents YAML frontmatter newline/delimiter injection via title and updated_at while preserving sanitized slug", () => {
    const dossier: DossierRow = {
      id: "d-yaml-inject\nslug: id-evil",
      user_id: DEFAULT_USER_ID,
      slug: "valid-slug",
      title: "Innocent Title\nslug: evil\n---\n# Injected",
      domain: "finance\nslug: domain-evil" as DossierRow["domain"],
      evolving_synthesis: null,
      updated_at: "2026-11-26T12:00:00Z\nslug: hijacked",
    };

    const md = buildDossierMarkdown(dossier, []);
    const lines = md.split("\n");
    expect(lines[0]).toBe("---");
    const closingIdx = lines.indexOf("---", 1);
    expect(closingIdx).toBeGreaterThan(1);

    const frontmatterLines = lines.slice(1, closingIdx);
    const frontmatterKeys = frontmatterLines.map((line) => {
      const colonIdx = line.indexOf(":");
      return colonIdx >= 0 ? line.slice(0, colonIdx) : line;
    });
    expect(frontmatterKeys).toEqual([
      "title",
      "domain",
      "slug",
      "dossier_id",
      "updated_at",
      "exported_at",
    ]);

    const slugLine = frontmatterLines.find((line) => line.startsWith("slug:"));
    expect(slugLine).toBe("slug: valid-slug");
    expect(frontmatterLines.some((line) => line.startsWith("slug: evil"))).toBe(
      false
    );
    expect(
      frontmatterLines.some((line) => line.startsWith("slug: hijacked"))
    ).toBe(false);

    // Markdown heading after frontmatter must be single-line safe
    const headingLine = lines[closingIdx + 2];
    expect(headingLine).toBe("# Innocent Title slug: evil --- # Injected");

    // Normal scalars remain clean & readable
    expect(sanitizeYamlScalar("美债流动性管道")).toBe("美债流动性管道");
    expect(sanitizeYamlScalar("line1\u0085line2\u2028line3\x00")).toBe(
      "line1 line2 line3"
    );
  });
});
