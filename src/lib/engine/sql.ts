export interface SqlMachineProblem {
  id: string;
  title: string;
  prompt: string;
  starter: string;
  schemaSql: string;
  sampleDataSql: string;
}

export const SQL_MACHINE_PROBLEMS: SqlMachineProblem[] = [
  {
    id: "company-placement-summary",
    title: "Company placement summary",
    prompt: "For every company, return its name as company, number of applications as applications, and total accepted offer amount as accepted_amount. Include companies with no applications, count each application once, and sort by company name.",
    starter: `SELECT
  c.name AS company,
  COUNT(a.id) AS applications,
  SUM(o.amount) AS accepted_amount
FROM companies c
LEFT JOIN drives d ON d.company_id = c.id
LEFT JOIN applications a ON a.drive_id = d.id
LEFT JOIN offers o ON o.application_id = a.id
GROUP BY c.id, c.name
ORDER BY c.name;`,
    schemaSql: `
CREATE TABLE companies (id integer primary key, name text not null);
CREATE TABLE drives (id integer primary key, company_id integer not null references companies(id), title text not null);
CREATE TABLE applications (id integer primary key, drive_id integer not null references drives(id), student_name text not null);
CREATE TABLE offers (id integer primary key, application_id integer not null references applications(id), amount integer not null, status text not null);
`,
    sampleDataSql: `
INSERT INTO companies VALUES (1, 'Aster Labs'), (2, 'Blue Fern'), (3, 'Cedar Systems');
INSERT INTO drives VALUES (1, 1, 'Graduate Engineer'), (2, 2, 'Data Associate');
INSERT INTO applications VALUES (1, 1, 'Asha'), (2, 1, 'Dev'), (3, 2, 'Mira');
INSERT INTO offers VALUES (1, 1, 800000, 'accepted'), (2, 2, 700000, 'declined'), (3, 3, 900000, 'accepted');
`,
  },
];

export interface MachineTestRef {
  language: "javascript" | "sql";
  problemIndex: number;
}

export function isReadOnlySelect(query: string): boolean {
  const sql = query.trim();
  return sql.length > 0 &&
    sql.length <= 5000 &&
    /^(select|with)\b/i.test(sql) &&
    !/[;](?=\s*\S)/.test(sql.replace(/;\s*$/, "")) &&
    !/--|\/\*|\*\//.test(sql);
}
