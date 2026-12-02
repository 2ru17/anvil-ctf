import index from '../generated/knowledge-index.json';

export interface KnowledgeSnippet {
  language: string;
  text: string;
  recipe?: string;
}

export interface KnowledgeSection {
  id: string;
  domain: string;
  document: string;
  title: string;
  tags: string[];
  commands: KnowledgeSnippet[];
  text: string;
  html: string;
}

export const knowledgeDomains = Object.keys(index);
export const knowledgeSections: KnowledgeSection[] = Object.entries(index).flatMap(
  ([domain, sections]) => sections.map((section) => ({ ...section, domain })),
);

export function matchesSearch(text: string, query: string): boolean {
  const normalized = text.toLowerCase();
  return query.toLowerCase().trim().split(/\s+/).every((term) => normalized.includes(term));
}

export function sectionSearchText(section: KnowledgeSection): string {
  return [section.domain, section.document, section.title, ...section.tags, section.text].join(' ');
}
