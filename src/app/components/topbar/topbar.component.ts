import { Component, EventEmitter, Output, inject } from '@angular/core';
import { ButtonModule } from 'primeng/button';
import { TagModule } from 'primeng/tag';
import { TooltipModule } from 'primeng/tooltip';
import { MessageService } from 'primeng/api';
import { AppStateService } from '../../services/app-state.service';
import { DocxCodecService } from '../../services/docx-codec.service';

@Component({
  selector: 'app-topbar',
  standalone: true,
  imports: [ButtonModule, TagModule, TooltipModule],
  templateUrl: './topbar.component.html',
  styleUrl: './topbar.component.scss',
})
export class TopbarComponent {
  readonly state = inject(AppStateService);
  private readonly docxCodec = inject(DocxCodecService);
  private readonly messageService = inject(MessageService);

  @Output() importDocxClick = new EventEmitter<void>();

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
