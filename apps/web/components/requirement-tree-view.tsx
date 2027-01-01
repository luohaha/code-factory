'use client';

import { useMemo, useState } from 'react';
import {
  Bot,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Network,
  UserRound,
} from 'lucide-react';

import { requirementLabel, requirementTone, StatusLabel } from '@/components/board';
import { Button } from '@/components/ui/button';
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty';
import type { RequirementDto } from '@/lib/agent-manager-client';
import { buildRequirementForest, type RequirementTreeNode } from '@/lib/requirement-tree';
import { useI18n } from '@/lib/i18n';

function compactId(id: string): string {
  return id.replace(/^req_/, '').slice(0, 7).toUpperCase();
}

function RequirementTreeCard({
  node,
  collapsed,
  onOpen,
  onToggle,
}: {
  node: RequirementTreeNode<RequirementDto>;
  collapsed: boolean;
  onOpen: (id: string) => void;
  onToggle: (id: string) => void;
}) {
  const { locale, t } = useI18n();
  const requirement = node.requirement;
  const hasChildren = node.children.length > 0;
  const updatedAt = new Intl.DateTimeFormat(locale === 'zh-CN' ? 'zh-CN' : 'en-US', {
    month: 'short',
    day: 'numeric',
  }).format(new Date(requirement.updatedAt));

  return (
    <article className="board-card group relative w-72 shrink-0 p-0">
      <button
        type="button"
        className="block w-full rounded-[10px] p-3 text-left"
        onClick={() => onOpen(requirement.id)}
        aria-label={t('Open {name}', { name: requirement.title })}
      >
        <span className="board-meta">
          <span className="board-id">REQ-{compactId(requirement.id)}</span>
          <StatusLabel tone={requirementTone[requirement.status]}>
            {t(requirementLabel[requirement.status])}
          </StatusLabel>
        </span>
        <span className="board-title mt-2 group-hover:underline">{requirement.title}</span>
        <span className="board-meta mt-3 border-t pt-2">
          <span className="flex items-center gap-1.5">
            {requirement.createdBy === 'rd_agent' ? <Bot className="size-4" /> : <UserRound className="size-4" />}
            {t(requirement.createdBy === 'rd_agent' ? 'Agent-created' : 'Human-created')}
          </span>
          <time dateTime={requirement.updatedAt}>{updatedAt}</time>
        </span>
      </button>

      {hasChildren ? (
        <Button
          type="button"
          variant="outline"
          size="icon-xs"
          className="absolute top-1/2 -right-3 z-10 -translate-y-1/2 rounded-full bg-card"
          onClick={() => onToggle(requirement.id)}
          aria-expanded={!collapsed}
          aria-label={t(collapsed ? 'Expand child requirements' : 'Collapse child requirements')}
          title={t('{count} child requirements', { count: node.children.length })}
        >
          <ChevronRight className={`transition-transform ${collapsed ? '' : 'rotate-90'}`} />
        </Button>
      ) : null}
    </article>
  );
}

function RequirementTreeBranch({
  node,
  collapsedIds,
  onOpen,
  onToggle,
}: {
  node: RequirementTreeNode<RequirementDto>;
  collapsedIds: ReadonlySet<string>;
  onOpen: (id: string) => void;
  onToggle: (id: string) => void;
}) {
  const collapsed = collapsedIds.has(node.requirement.id);
  return (
    <li className="requirement-tree-branch" role="treeitem" aria-expanded={node.children.length ? !collapsed : undefined}>
      <RequirementTreeCard node={node} collapsed={collapsed} onOpen={onOpen} onToggle={onToggle} />
      {node.children.length > 0 && !collapsed ? (
        // Nested treeitems need a group, and their li elements need a list parent.
        // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role
        <ul className="requirement-tree-children" role="group">
          {node.children.map((child) => (
            <RequirementTreeBranch
              key={child.requirement.id}
              node={child}
              collapsedIds={collapsedIds}
              onOpen={onOpen}
              onToggle={onToggle}
            />
          ))}
        </ul>
      ) : null}
    </li>
  );
}

export function RequirementTreeView({
  requirements,
  visibleRequirementIds,
  loading,
  filtered,
  onOpen,
}: {
  requirements: readonly RequirementDto[];
  visibleRequirementIds: ReadonlySet<string>;
  loading: boolean;
  filtered: boolean;
  onOpen: (id: string) => void;
}) {
  const { t } = useI18n();
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(() => new Set());
  const forest = useMemo(
    () => buildRequirementForest(requirements, visibleRequirementIds),
    [requirements, visibleRequirementIds],
  );
  const collapseAll = () => {
    const ids = new Set<string>();
    const visit = (node: RequirementTreeNode<RequirementDto>) => {
      if (node.children.length) ids.add(node.requirement.id);
      for (const child of node.children) visit(child);
    };
    for (const root of forest) visit(root);
    setCollapsedIds(ids);
  };

  const toggle = (id: string) => {
    setCollapsedIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  if (forest.length === 0) {
    return (
      <Empty className="min-h-[calc(100vh-260px)] border">
        <EmptyHeader>
          <EmptyMedia variant="icon"><Network /></EmptyMedia>
          <EmptyTitle>{loading ? t('Loading…') : t(filtered ? 'No matching relationships' : 'No relationship data')}</EmptyTitle>
          <EmptyDescription>
            {t(filtered ? 'Try changing the filters or search query.' : 'Create requirements or let an RD Agent propose follow-up work to build the tree.')}
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  return (
    <div className="min-w-max px-1 pb-4">
      <div className="mb-4 flex items-center justify-end gap-1.5">
        <Button variant="ghost" size="xs" onClick={collapseAll}>
          <ChevronsDownUp data-icon="inline-start" />{t('Collapse all')}
        </Button>
        <Button variant="ghost" size="xs" onClick={() => setCollapsedIds(new Set())}>
          <ChevronsUpDown data-icon="inline-start" />{t('Expand all')}
        </Button>
      </div>
      <ul className="requirement-tree-roots" role="tree" aria-label={t('Requirement relationship tree')}>
        {forest.map((root) => (
          <RequirementTreeBranch
            key={root.requirement.id}
            node={root}
            collapsedIds={collapsedIds}
            onOpen={onOpen}
            onToggle={toggle}
          />
        ))}
      </ul>
    </div>
  );
}
