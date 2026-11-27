import type { StudyArticleRow } from "@polyglot-intel/contracts";

export function formatLangZh(lang: string): string {
  switch (lang) {
    case "en":
      return "英语";
    case "ja":
      return "日语";
    case "de":
      return "德语";
    case "tri_relay":
      return "三语";
    case "mixed":
      return "多语";
    default:
      return lang;
  }
}

export function formatDomainZh(domain: string): string {
  switch (domain) {
    case "finance":
      return "财经";
    case "politics":
      return "时政";
    case "ai":
      return "AI";
    default:
      return domain;
  }
}

export function formatReadStatusZh(
  status: StudyArticleRow["read_status"]
): string {
  switch (status) {
    case "unread":
      return "未读";
    case "in_progress":
      return "在读";
    case "completed":
      return "已读";
    case "fluency_loop":
      return "听读中";
  }
}

export function formatEstimateMinutesZh(
  audioDurationSec?: number | null
): string {
  const sec = audioDurationSec && audioDurationSec > 0 ? audioDurationSec : 180;
  const mins = Math.max(1, Math.round(sec / 60));
  return `约 ${mins} 分钟`;
}

export function formatTimeSec(sec: number): string {
  const safe = Math.max(0, Math.floor(sec));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${m}:${s.toString().padStart(2, "0")}`;
}

export function formatTierLabelZh(tier: number): string {
  switch (tier) {
    case 0:
      return "生词";
    case 1:
      return "巩固中";
    case 2:
      return "熟悉";
    default:
      return "已掌握";
  }
}
