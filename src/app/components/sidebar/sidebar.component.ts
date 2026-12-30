import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { TreeNode, MessageService } from 'primeng/api';
import { TreeModule, TreeNodeSelectEvent } from 'primeng/tree';
import { ButtonModule } from 'primeng/button';
import { DialogModule } from 'primeng/dialog';
import { InputTextModule } from 'primeng/inputtext';
import { TagModule } from 'primeng/tag';
import { TooltipModule } from 'primeng/tooltip';
import { PageStatus, getPageStatusMeta } from '../../models/editor.models';
import { AppStateService } from '../../services/app-state.service';

interface SidebarNodeData {
  kind: 'workspace' | 'project' | 'page';
  workspaceId: string;
  projectId?: string;
  pageId?: string;
  pageStatus?: PageStatus;
  completedPages?: number;
  totalPages?: number;
  pendingCount?: number;
  origin?: string;
}

@Component({
  selector: 'app-sidebar',
  standalone: true,
  imports: [
    FormsModule,
    TreeModule,
    ButtonModule,
    DialogModule,
    InputTextModule,
    TagModule,
    TooltipModule,
  ],
  templateUrl: './sidebar.component.html',
  styleUrl: './sidebar.component.scss',
})
export class SidebarComponent {
  readonly state = inject(AppStateService);
  private readonly messageService = inject(MessageService);

  private readonly expandedKeys = signal<Record<string, boolean>>({
    'ws-editorial': true,
    'proj-annual-report': true,
    'proj-launch-brief': true,
    'ws-legal': true,
    'proj-msa': true,
  });

  readonly treeNodes = computed<TreeNode<SidebarNodeData>[]>(() => {
    const expanded = this.expandedKeys();
    return this.state.workspaces().map((ws) => ({
      key: ws.id,
      label: ws.name,
      icon: 'pi pi-briefcase',
      expanded: expanded[ws.id] ?? true,
      selectable: false,
      data: { kind: 'workspace', workspaceId: ws.id },
      children: ws.projects.map((proj) => {
        const completedPages = proj.pages.filter((pg) => pg.status === 'complete').length;
        return {
          key: proj.id,
          label: proj.name,
          icon: 'pi pi-folder',
          expanded: expanded[proj.id] ?? true,
          selectable: false,
          data: {
            kind: 'project',
            workspaceId: ws.id,
            projectId: proj.id,
            completedPages,
            totalPages: proj.pages.length,
          },
          children: proj.pages.map((pg) => ({
            key: pg.id,
            label: pg.title,
            icon: 'pi pi-file-edit',
            leaf: true,
            selectable: true,
            data: {
              kind: 'page',
              workspaceId: ws.id,
              projectId: proj.id,
              pageId: pg.id,
              pageStatus: pg.status ?? 'pending',
              pendingCount: pg.hunks.filter((h) => h.status === 'pending').length,
              origin: pg.sourceOrigin,
            },
          })),
        };
      }),
    }));
  });

  readonly selectedNode = computed<TreeNode<SidebarNodeData> | null>(() => {
    const activePageId = this.state.activePageId();
    for (const wsNode of this.treeNodes()) {
      for (const projNode of wsNode.children ?? []) {
        for (const pageNode of projNode.children ?? []) {
          if (pageNode.key === activePageId) {
            return pageNode as TreeNode<SidebarNodeData>;
          }
        }
      }
    }
    return null;
  });

  // Creation dialog state
  dialogMode: 'workspace' | 'project' | 'page' | null = null;
  dialogVisible = false;
  dialogInput = '';
  targetWorkspaceId = '';
  targetProjectId = '';

  onNodeSelect(event: TreeNodeSelectEvent): void {
    const data = event.node.data as SidebarNodeData | undefined;
    if (data?.kind === 'page' && data.projectId && data.pageId) {
      this.state.selectPage(data.workspaceId, data.projectId, data.pageId);
    }
  }

  onNodeExpand(key: string): void {
    this.expandedKeys.update((map) => ({ ...map, [key]: true }));
  }

  onNodeCollapse(key: string): void {
    this.expandedKeys.update((map) => ({ ...map, [key]: false }));
  }

  openNewWorkspace(): void {
    this.dialogMode = 'workspace';
    this.dialogInput = '';
    this.dialogVisible = true;
  }

  openNewProject(workspaceId: string, event: Event): void {
    event.stopPropagation();
    this.dialogMode = 'project';
    this.targetWorkspaceId = workspaceId;
    this.dialogInput = '';
    this.dialogVisible = true;
  }

  openNewPage(workspaceId: string, projectId: string, event: Event): void {
    event.stopPropagation();
    this.dialogMode = 'page';
    this.targetWorkspaceId = workspaceId;
    this.targetProjectId = projectId;
    this.dialogInput = '';
    this.dialogVisible = true;
  }

  deleteWorkspace(workspaceId: string, event: Event): void {
    event.stopPropagation();
    this.state.deleteWorkspace(workspaceId);
  }

  cyclePageStatus(pageId: string, event: Event): void {
    event.stopPropagation();
    this.state.cyclePageStatus(pageId);
  }

  getStatusIcon(status?: PageStatus): string {
    return getPageStatusMeta(status).icon;
  }

  getStatusTooltip(status?: PageStatus): string {
    return `Status: ${getPageStatusMeta(status).label} (click to change)`;
  }

  get dialogTitle(): string {
    if (this.dialogMode === 'workspace') return 'Create New Workspace';
    if (this.dialogMode === 'project') return 'Create New Project';
    return 'Add New Page';
  }

  get dialogPlaceholder(): string {
    if (this.dialogMode === 'workspace') return 'e.g. Marketing Copy';
    if (this.dialogMode === 'project') return 'e.g. Spring Catalog.docx';
    return 'e.g. Page 4 — Appendix';
  }

  submitDialog(): void {
    const name = this.dialogInput.trim();
    if (!name) return;

    if (this.dialogMode === 'workspace') {
      this.state.addWorkspace(name);
      this.messageService.add({ severity: 'success', summary: 'Workspace Created', detail: name, life: 2000 });
    } else if (this.dialogMode === 'project') {
      this.state.addProject(this.targetWorkspaceId, name);
      this.onNodeExpand(this.targetWorkspaceId);
      this.messageService.add({ severity: 'success', summary: 'Project Created', detail: name, life: 2000 });
    } else if (this.dialogMode === 'page') {
      this.state.addPage(this.targetWorkspaceId, this.targetProjectId, name);
      this.onNodeExpand(this.targetWorkspaceId);
      this.onNodeExpand(this.targetProjectId);
      this.messageService.add({ severity: 'success', summary: 'Page Added', detail: name, life: 2000 });
    }

    this.dialogVisible = false;
  }
}
