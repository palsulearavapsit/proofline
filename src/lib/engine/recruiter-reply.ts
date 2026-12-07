import { parseDates } from "./schedule";
import { ROLE_BY_ID } from "../taxonomy";

export interface RecruiterDriveConstraints {
  companyName: string;
  role: string;
  capacity: number;
  rounds: string[];
  preferredDates: Date[];
}

export function parseRecruiterReplyFallback(text: string, companyName = "", now = new Date()): RecruiterDriveConstraints {
  const lower = text.toLowerCase();
  const role = /full[\s-]?stack/i.test(lower) ? "fullstack"
    : /data analyst|analytics/i.test(lower) ? "data_analyst"
      : /machine learning|ml engineer/i.test(lower) ? "ml_engineer"
        : /devops|cloud engineer/i.test(lower) ? "devops"
          : /front[\s-]?end/i.test(lower) ? "frontend"
            : /backend|back[\s-]?end|server[- ]side/i.test(lower) ? "backend"
              : "";
  if (!ROLE_BY_ID[role]) throw new Error("Could not identify a supported role from the reply. Include a clear role title.");

  const capacityMatch = lower.match(/(?:capacity\s*(?:of|:|=)?\s*|for\s+)(\d{1,5})\s*(?:students?|candidates?|attendees?|participants?|seats?|people)?\b/)
    ?? lower.match(/\b(\d{1,5})\s*(?:students?|candidates?|attendees?|participants?|seats?)\b/);
  const capacity = Number(capacityMatch?.[1]);
  if (!Number.isInteger(capacity) || capacity < 1 || capacity > 5000) {
    throw new Error("Could not identify required student capacity. Include a value such as “120 students”.");
  }

  const rounds: string[] = [];
  for (const match of lower.matchAll(/round\s*\d+\s*[:\-]\s*([^.\n;]+)/g)) {
    const name = match[1].trim().replace(/\s+/g, " ").slice(0, 80);
    if (name && !rounds.includes(name)) rounds.push(name);
  }
  if (!rounds.length) {
    const roundList = lower.match(/\brounds?\s*:\s*([^.\n]+)/)?.[1];
    if (roundList) {
      for (const name of roundList.split(/,|;|\band\b|\bfollowed by\b/).map((part) => part.trim()).filter(Boolean)) {
        const cleaned = name.replace(/\s+/g, " ").slice(0, 80);
        if (!rounds.includes(cleaned)) rounds.push(cleaned);
      }
    }
  }
  if (!rounds.length) {
    const list = lower.match(/\b\d+\s+rounds?\s*[:\-]\s*([^.\n]+)/)?.[1];
    if (list) {
      for (const name of list.split(/,|;|\band\b|\bfollowed by\b/).map((part) => part.trim()).filter(Boolean)) {
        const cleaned = name.replace(/\s+/g, " ").slice(0, 80);
        if (!rounds.includes(cleaned)) rounds.push(cleaned);
      }
    }
  }
  if (!rounds.length) {
    for (const [pattern, name] of [
      [/\b(online|coding|aptitude)\s+(assessment|test|round)\b/, "online assessment"],
      [/\btechnical\s+(interview|round)\b/, "technical interview"],
      [/\b(managerial|hr|human resources)\s+(interview|round)\b/, "HR interview"],
    ] as const) {
      if (pattern.test(lower)) rounds.push(name);
    }
  }

  return { companyName, role, capacity, rounds, preferredDates: parseDates(text, now) };
}
