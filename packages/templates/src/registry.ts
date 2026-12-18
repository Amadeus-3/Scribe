import {
  isRtlLanguage,
  type AspectRatio,
  type TemplateDefinition,
  type TemplateKind,
} from './types';

const REGISTRY = new Map<string, TemplateDefinition>();

export function defineTemplate(def: TemplateDefinition): TemplateDefinition {
  REGISTRY.set(def.id, def);
  return def;
}

export function getTemplate(id: string): TemplateDefinition | undefined {
  return REGISTRY.get(id);
}

export function listTemplates(filter?: {
  kind?: TemplateKind;
  aspectRatio?: AspectRatio;
  language?: string;
}): TemplateDefinition[] {
  const needsRtl = filter?.language ? isRtlLanguage(filter.language) : false;
  return [...REGISTRY.values()].filter((tpl) => {
    if (filter?.kind && tpl.kind !== filter.kind) return false;
    if (filter?.aspectRatio && !tpl.aspectRatios.includes(filter.aspectRatio)) return false;
    if (needsRtl && !tpl.rtl) return false;
    return true;
  });
}
