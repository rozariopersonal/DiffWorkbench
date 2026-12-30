import { Component, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ToastModule } from 'primeng/toast';
import { DialogModule } from 'primeng/dialog';
import { ButtonModule } from 'primeng/button';
import { InputTextModule } from 'primeng/inputtext';
import { SelectModule } from 'primeng/select';
import { RadioButtonModule } from 'primeng/radiobutton';
import { SplitterModule } from 'primeng/splitter';
import { MessageService } from 'primeng/api';
import { TopbarComponent } from './components/topbar/topbar.component';
import { SidebarComponent } from './components/sidebar/sidebar.component';
import { WorkbenchComponent } from './components/workbench/workbench.component';
import { AppStateService } from './services/app-state.service';
import { DocxCodecService } from './services/docx-codec.service';

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [
    FormsModule,
    ToastModule,
    DialogModule,
    ButtonModule,
    InputTextModule,
    SelectModule,
    RadioButtonModule,
    SplitterModule,
    TopbarComponent,
    SidebarComponent,
    WorkbenchComponent,
  ],
  templateUrl: './app.html',
  styleUrl: './app.scss',
})
export class App {
  readonly state = inject(AppStateService);
  private readonly docxCodec = inject(DocxCodecService);
  private readonly messageService = inject(MessageService);

  importDialogVisible = false;
  importTargetMode: 'new-workspace' | 'existing-workspace' = 'new-workspace';
  importWorkspaceName = '';
  importExistingWorkspaceId = '';
  importFileName = '';
  importFileBase64 = '';
  importFileText: string | undefined;
  importing = false;

  openImportDialog(): void {
    this.importExistingWorkspaceId = this.state.activeWorkspaceId();
    this.importTargetMode =
      this.state.workspaces().length === 0 ? 'new-workspace' : this.importTargetMode;
    this.importFileName = '';
    this.importFileBase64 = '';
    this.importFileText = undefined;
    this.importWorkspaceName = '';
    this.importDialogVisible = true;
  }

  async onBrowseDocument(): Promise<void> {
    if (window.electronAPI?.isElectron) {
      const picked = await window.electronAPI.openDocumentFile();
      if (picked) {
        this.importFileName = picked.fileName;
        this.importFileBase64 = picked.base64;
        this.importFileText = picked.text;
        if (!this.importWorkspaceName) {
          this.importWorkspaceName = picked.fileName.replace(/\.(md|markdown|docx)$/i, '');
        }
      }
      return;
    }
    const input = document.getElementById('document-file-picker') as HTMLInputElement | null;
    input?.click();
  }

  async onFilePicked(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;

    this.importFileName = file.name;
    this.importFileBase64 = await this.docxCodec.fileToBase64(file);
    this.importFileText = /\.(md|markdown)$/i.test(file.name) ? await file.text() : undefined;
    if (!this.importWorkspaceName) {
      this.importWorkspaceName = file.name.replace(/\.(md|markdown|docx)$/i, '');
    }
    input.value = '';
  }

  async confirmImport(): Promise<void> {
    if ((!this.importFileBase64 && this.importFileText === undefined) || !this.importFileName) {
      return;
    }
    this.importing = true;
    try {
      const pageCount = await this.state.importDocument({
        fileName: this.importFileName,
        base64: this.importFileBase64,
        text: this.importFileText,
        targetMode: this.importTargetMode,
        workspaceName: this.importWorkspaceName,
        existingWorkspaceId: this.importExistingWorkspaceId,
      });
      this.importDialogVisible = false;
      this.messageService.add({
        severity: 'success',
        summary: 'Document Imported',
        detail: `Split "${this.importFileName}" into ${pageCount} page${pageCount === 1 ? '' : 's'}.`,
        life: 2800,
      });
    } catch (err) {
      this.messageService.add({
        severity: 'error',
        summary: 'Import Failed',
        detail: err instanceof Error ? err.message : 'Unable to parse file.',
        life: 3500,
      });
    } finally {
      this.importing = false;
    }
  }
}
