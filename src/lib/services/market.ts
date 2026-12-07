import "server-only";
import { audit } from "../audit";
import { marketTrends, gapSentence, needsTrainingProposal } from "../engine/gap";
import { one, rows, type Tx } from "../db";
import { cohort } from "./metrics";
import { extractSkills, skillName } from "../taxonomy";

export async function persistLiveJD(
  tx: Tx,
  tenantId: string,
  actor: string,
  companyId: string | null,
  title: string,
  text: string,
): Promise<{ id: number; skills: string[]; proposals: number }> {
  if (companyId && !await one(tx, "select id from companies where id=$1", [companyId])) {
    throw new Error("Company not found in this tenant.");
  }
  const skills = extractSkills(text);
  const jd = await one<{ id: number }>(
    tx,
    "insert into job_descriptions (tenant_id, company_id, title, text, skills) values ($1,$2,$3,$4,$5) returning id",
    [tenantId, companyId, title, text, JSON.stringify(skills)],
  );
  const jobs = await rows<{ skills: string[]; posted_at: string }>(
    tx,
    "select skills, posted_at from market_jobs union all select skills, posted_at from job_descriptions",
  );
  const trends = marketTrends(jobs);
  const students = await cohort(tx);
  let proposals = 0;

  for (const skill of skills) {
    const trend = trends.find((item) => item.skill === skill);
    const coverage = Math.round((students.filter((student) => student.states[skill] === "verified").length / Math.max(1, students.length)) * 100);
    if (!trend || !needsTrainingProposal(trend.recentPct, coverage)) continue;
    const existing = await one(tx,
      "select id from agent_actions where kind='training.recommend' and status='proposed' and payload->>'skill'=$1",
      [skill],
    );
    if (existing) continue;
    const summary = `Add ${skillName(skill)} training: ${trend.recentPct}% of new jobs ask for it, ${coverage}% of the batch is verified`;
    const explanation = [
      gapSentence(trend, coverage),
      `Demand exceeds 30% while verified cohort coverage is below 15%, after ingesting "${title}".`,
    ];
    const payload = { skill, demand: trend.recentPct, prior: trend.priorPct, coverage, jobDescriptionId: jd!.id };
    const action = await one<{ id: number }>(
      tx,
      "insert into agent_actions (tenant_id, agent, kind, summary, payload, explanation, affects_candidacy, status) values ($1,'industry-gap-agent','training.recommend',$2,$3,$4,false,'proposed') returning id",
      [tenantId, summary, JSON.stringify(payload), JSON.stringify(explanation)],
    );
    await audit(tx, tenantId, "industry-gap-agent", "agent.training.recommend", "agent_action", action!.id, { summary, status: "proposed" });
    proposals++;
  }

  await audit(tx, tenantId, actor, "jd.ingested", "job_description", jd!.id, { title, companyId, skills, proposals });
  return { id: jd!.id, skills, proposals };
}
