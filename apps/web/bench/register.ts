// Made-up entries of a register of marks, such as a trade marks journal prints: short labelled lines
// with numbers, codes and e-mail addresses, which prose has almost none of. Every name is invented,
// the domains are reserved for examples (RFC 2606) and the phone numbers for fiction (Ofcom).

export interface Field {
  /** Printed in bold before the text. */
  label: string;
  text: string;
  /** A picture (a ring with a pattern in it, no words) printed in place of a line. */
  logo?: true;
}

const MARKS = ['VELTRIS', 'OMBRALUX', 'KESTAVO 40', 'PRUNELLA GOLD', 'TARNOX', 'SILVANTE', 'QUORIL 250 SC'];
const OWNERS = ['Harrow Vale', 'Ostrava Bright', 'Lindmere', 'Pinecroft', 'Tolland Bay', 'Marrow Hill'];
const TRADES = ['CHEMICALS LIMITED', 'TRADING COMPANY', 'HOLDINGS AG', 'FOODS GMBH', 'SUPPLIES LTD'];
const AGENTS = ['Wexcombe & Dray', 'Fenner Oake LLP', 'Tilda Marsh', 'Corrin, Vale & Partners'];
const STREETS = ['Mill Lane', 'Harbour Road', 'Station Street', 'Orchard Close', 'Kiln Way'];
const TOWNS = ['Eastmere', 'Port Allen', 'Northwick', 'Saltby', 'Greyford'];
const MAILBOXES = ['info', 'admin', 'mail', 'contact', 'legal.office'];
const DOMAINS = ['example.com', 'example.org', 'example.net'];
const GOODS = [
  'CHEMICALS USED IN INDUSTRY, SCIENCE AND PHOTOGRAPHY, AS WELL AS IN AGRICULTURE AND FORESTRY',
  'ADHESIVES FOR USE IN INDUSTRY',
  'FERTILIZERS; COMPOST; MANURES',
  'TANNING SUBSTANCES; TEMPERING AND SOLDERING PREPARATIONS',
  'PLANT GROWTH REGULATING PREPARATIONS; PREPARATIONS FOR THE TREATMENT OF SEEDS',
  'PAINTS, VARNISHES AND LACQUERS; PRESERVATIVES AGAINST RUST',
  'SOAPS; PERFUMERY; ESSENTIAL OILS',
];

/** One entry, its lines in order. */
export function registerEntry(random: () => number): Field[] {
  const pick = <T>(from: readonly T[]): T => from[Math.floor(random() * from.length)] as T;
  const digits = (count: number) => Array.from({ length: count }, () => Math.floor(random() * 10)).join('');
  const mail = (name: string) =>
    `${pick(MAILBOXES)}@${name
      .toLowerCase()
      .replace(/[^a-z]+/g, '-')
      .replace(/-$/, '')}.${pick(DOMAINS)}`;
  const owner = pick(OWNERS);
  const agent = pick(AGENTS);
  const goods = Array.from({ length: 2 + Math.floor(random() * 4) }, () => pick(GOODS));
  return [
    {
      label: 'Registration Number :',
      text: `R/TM/O/2031/${digits(5)} May ${1 + Math.floor(random() * 28)}, 2031 (1)`,
    },
    { label: pick(MARKS), text: '' },
    ...(random() < 0.4 ? [{ label: '', text: '', logo: true as const }] : []),
    { label: 'Class :', text: `Class ${random() < 0.7 ? 1 : 1 + Math.floor(random() * 45)}` },
    { label: 'Description :', text: `${[...new Set(goods)].join('; ')}.` },
    { label: 'Applicant Name :', text: `${owner.toUpperCase()} ${pick(TRADES)}` },
    { label: 'Applicant Email:', text: mail(owner) },
    {
      label: 'Applicant Address:',
      text: `Suite ${100 + Math.floor(random() * 90)}B, ${1 + Math.floor(random() * 199)} ${pick(STREETS)}, ${pick(TOWNS)}`,
    },
    { label: 'Applicant Phone:', text: `07700900${digits(3)}` },
    { label: 'REF :', text: `${digits(12)} (QPNMW6${digits(17)})` },
    { label: 'Attorney Name :', text: agent.toUpperCase() },
    { label: 'Attorney Email :', text: mail(agent) },
  ];
}
