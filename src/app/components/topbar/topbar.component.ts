import { Component, EventEmitter, Output, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ButtonModule } from 'primeng/button';
import { SelectModule } from 'primeng/select';
import { TagModule } from 'primeng/tag';
import { TooltipModule } from 'primeng/tooltip';
import { MessageService } from 'primeng/api';
import { PAGE_STATUS_OPTIONS, PageStatus, getPageStatusMeta } from '../../models/editor.models';
import { AppStateService } from '../../services/app-state.service';
import { DocxCodecService } from '../../services/docx-codec.service';
import { FirebaseCollabService } from '../../services/firebase-collab.service';
import { GoogleDriveSyncService } from '../../services/google-drive-sync.service';

@Component({
  selector: 'app-topbar',
  standalone: true,
  imports: [FormsModule, ButtonModule, SelectModule, TagModule, TooltipModule],
  templateUrl: './topbar.component.html',
  styleUrl: './topbar.component.scss',
})
export class TopbarComponent {
  readonly state = inject(AppStateService);
  readonly drive = inject(GoogleDriveSyncService);
  readonly collab = inject(FirebaseCollabService);
  private readonly docxCodec = inject(DocxCodecService);
  private readonly messageService = inject(MessageService);

  readonly statusOptions = PAGE_STATUS_OPTIONS;

  @Output() importDocxClick = new EventEmitter<void>();

  onPrevPage(): void {
    this.state.goToAdjacentPage(-1);
  }

  onNextPage(): void {
    this.state.goToAdjacentPage(1);
  }

  onPageStatusChange(status: PageStatus): void {
    this.state.setActivePageStatus(status);
    const meta = getPageStatusMeta(status);
    this.messageService.add({
      severity: status === 'complete' ? 'success' : status === 'in_progress' ? 'warn' : 'info',
      summary: 'Page Status Updated',
      detail: `Marked as ${meta.label}`,
      life: 1800,
    });
  }

  onExportMarkdown(): void {
    const exported = this.state.exportActiveProjectMarkdown();
    if (!exported) return;
    const blob = new Blob([exported.content], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = exported.fileName;
    anchor.click();
    URL.revokeObjectURL(url);
    this.messageService.add({
      severity: 'success',
      summary: 'Exported .md',
      detail: `Downloaded "${exported.fileName}".`,
      life: 2400,
    });
  }

  onAcceptAll(): void {
    this.state.setAllHunksStatus('accepted');
    this.messageService.add({
      severity: 'success',
      summary: 'Accepted All',
      detail: 'All changes applied to Final Page.',
      life: 2200,
    });
  }

  onRejectAll(): void {
    this.state.setAllHunksStatus('rejected');
    this.messageService.add({
      severity: 'info',
      summary: 'Rejected All',
      detail: 'All changes reverted to original text.',
      life: 2200,
    });
  }

  async onExportDocx(): Promise<void> {
    try {
      const exported = await this.state.exportActiveProjectDocx();
      if (!exported) return;

      if (window.electronAPI?.isElectron) {
        const res = await window.electronAPI.saveDocxFile(exported.fileName, exported.base64);
        if (res) {
          this.messageService.add({
            severity: 'success',
            summary: 'Exported .docx',
            detail: `Saved to ${res.filePath}`,
            life: 3000,
          });
        }
        return;
      }

      const blob = this.docxCodec.base64ToBlob(exported.base64);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = exported.fileName;
      anchor.click();
      URL.revokeObjectURL(url);

      this.messageService.add({
        severity: 'success',
        summary: 'Exported .docx',
        detail: `Downloaded "${exported.fileName}" with preserved formatting.`,
        life: 2600,
      });
    } catch (err) {
      this.messageService.add({
        severity: 'error',
        summary: 'Export Failed',
        detail: err instanceof Error ? err.message : 'Could not export .docx file.',
        life: 3200,
      });
    }
  }
}
