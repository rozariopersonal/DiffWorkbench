import { Component, EventEmitter, Output, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ButtonModule } from 'primeng/button';
import { MenuModule } from 'primeng/menu';
import { TooltipModule } from 'primeng/tooltip';
import { MenuItem, MessageService } from 'primeng/api';
import { AppStateService } from '../../services/app-state.service';
import { DocxCodecService } from '../../services/docx-codec.service';
import { FirebaseCollabService } from '../../services/firebase-collab.service';

@Component({
  selector: 'app-topbar',
  standalone: true,
  imports: [FormsModule, ButtonModule, MenuModule, TooltipModule],
  templateUrl: './topbar.component.html',
  styleUrl: './topbar.component.scss',
})
export class TopbarComponent {
  readonly state = inject(AppStateService);
  readonly collab = inject(FirebaseCollabService);
  private readonly docxCodec = inject(DocxCodecService);
  private readonly messageService = inject(MessageService);

  readonly exportMenuItems: MenuItem[] = [
    {
      label: 'Export Project (.docx)',
      icon: 'pi pi-file-word',
      command: () => void this.onExportDocx(),
    },
    {
      label: 'Export Project (.md)',
      icon: 'pi pi-file-export',
      command: () => this.onExportMarkdown(),
    },
  ];

  @Output() importDocxClick = new EventEmitter<void>();

  onPrevPage(): void {
    this.state.goToAdjacentPage(-1);
  }

  onNextPage(): void {
    this.state.goToAdjacentPage(1);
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
