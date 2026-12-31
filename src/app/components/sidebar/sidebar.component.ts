import { Component, EventEmitter, Output, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { TreeNode, MessageService } from 'primeng/api';
import { TreeModule, TreeNodeSelectEvent } from 'primeng/tree';
import { ButtonModule } from 'primeng/button';
import { DialogModule } from 'primeng/dialog';
import { InputTextModule } from 'primeng/inputtext';
import { TagModule } from 'primeng/tag';
import { TooltipModule } from 'primeng/tooltip';
import { PageLockAvatar, PageStatus, getPageStatusMeta } from '../../models/editor.models';
import { AppStateService } from '../../services/app-state.service';
import { FirebaseCollabService } from '../../services/firebase-collab.service';

interface SidebarNodeData {
  kind: 'workspace' | 'project' | 'page';
  workspaceId: string;
  projectId?: string;
  pageId?: string;
  pageNumber?: number;
  pageStatus?: PageStatus;
  completedPages?: number;
  totalPages?: number;
  pendingCount?: number;
  origin?: string;
  lockAvatar?: PageLockAvatar | null;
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
  private readonly collab = inject(FirebaseCollabService);
  private readonly messageService = inject(MessageService);

  @Output() importDocumentClick = new EventEmitter<void>();

  readonly filterQuery = signal<string>('');
  readonly statusFilter = signal<'all' | PageStatus>('all');

  private readonly expandedKeys = signal<Record<string, boolean>>({});

  readonly treeNodes = computed<TreeNode<SidebarNodeData>[]>(() => {
    const expanded = this.expandedKeys();
    const query = this.filterQuery().trim().toLowerCase();
    const sFilter = this.statusFilter();

    return this.state.workspaces().map((ws) => ({
      key: ws.id,
      label: ws.name,
      icon: 'pi pi-briefcase',
      expanded: expanded[ws.id] ?? true,
      selectable: false,
      data: { kind: 'workspace', workspaceId: ws.id },
      children: ws.projects.map((proj) => {
        const completedPages = proj.pages.filter((pg) => pg.status === 'complete').length;
        const filteredPages = proj.pages.filter((pg) => {
          const st = pg.status ?? 'pending';
          if (sFilter !== 'all' && st !== sFilter) return false;
          if (query && !pg.title.toLowerCase().includes(query)) return false;
          return true;
        });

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
          children: filteredPages.map((pg) => ({
            key: pg.id,
            label: pg.title,
            icon: 'pi pi-file',
            leaf: true,
            selectable: true,
            data: {
              kind: 'page',
              workspaceId: ws.id,
              projectId: proj.id,
              pageId: pg.id,
              pageNumber: pg.pageNumber,
              pageStatus: pg.status ?? 'pending',
              pendingCount: pg.hunks.filter((h) => h.status === 'pending').length,
              origin: pg.sourceOrigin,
              lockAvatar: this.collab.getPageLockAvatar(pg),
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

  // Creation & rename dialog state
  dialogMode: 'workspace' | 'project' | 'page' | 'rename-project' | 'rename-page' | null = null;
  dialogVisible = false;
  dialogInput = '';
  targetWorkspaceId = '';
  targetProjectId = '';
  targetPageId = '';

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

  openRenameProject(workspaceId: string, projectId: string, currentName: string, event: Event): void {
    event.stopPropagation();
    this.dialogMode = 'rename-project';
    this.targetWorkspaceId = workspaceId;
    this.targetProjectId = projectId;
    this.dialogInput = currentName;
    this.dialogVisible = true;
  }

  openRenamePage(pageId: string, currentTitle: string, event: Event): void {
    event.stopPropagation();
    this.dialogMode = 'rename-page';
    this.targetPageId = pageId;
    this.dialogInput = currentTitle;
    this.dialogVisible = true;
  }

  deletePage(workspaceId: string, projectId: string, pageId: string, event: Event): void {
    event.stopPropagation();
    this.state.deletePage(workspaceId, projectId, pageId);
    this.messageService.add({ severity: 'info', summary: 'Page Removed', life: 1600 });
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
    if (this.dialogMode === 'rename-project') return 'Rename Project';
    if (this.dialogMode === 'rename-page') return 'Rename Page';
    return 'Add New Page';
  }

  get dialogSubmitLabel(): string {
    return this.dialogMode === 'rename-project' || this.dialogMode === 'rename-page'
      ? 'Save'
      : 'Create';
  }

  get dialogPlaceholder(): string {
    if (this.dialogMode === 'workspace') return 'e.g. Marketing Copy';
    if (this.dialogMode === 'project' || this.dialogMode === 'rename-project') {
      return 'e.g. Spring Catalog.docx';
    }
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
    } else if (this.dialogMode === 'rename-project') {
      this.state.renameProject(this.targetWorkspaceId, this.targetProjectId, name);
      this.messageService.add({ severity: 'success', summary: 'Project Renamed', detail: name, life: 1800 });
    } else if (this.dialogMode === 'rename-page') {
      this.state.renamePage(this.targetPageId, name);
      this.messageService.add({ severity: 'success', summary: 'Page Renamed', detail: name, life: 1800 });
    }

    this.dialogVisible = false;
  }
}
