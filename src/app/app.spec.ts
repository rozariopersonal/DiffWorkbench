import { TestBed } from '@angular/core/testing';
import { providePrimeNG } from 'primeng/config';
import Aura from '@primeuix/themes/aura';
import { MessageService } from 'primeng/api';
import { App } from './app';
import { AppStateService } from './services/app-state.service';

describe('App', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [App],
      providers: [
        providePrimeNG({
          theme: {
            preset: Aura,
          },
        }),
        MessageService,
      ],
    }).compileComponents();
  });

  it('should create the app with empty initial workspaces', () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const compiled = fixture.nativeElement as HTMLElement;
    expect(fixture.componentInstance).toBeTruthy();
    expect(compiled.textContent).toContain('DiffProject');
    expect(compiled.textContent).toContain('Start Proofreading');
  });

  it('should render live Markdown three-column workbench when a workspace exists', async () => {
    const fixture = TestBed.createComponent(App);
    const state = TestBed.inject(AppStateService);
    state.addWorkspace('Editorial');
    fixture.detectChanges();
    await fixture.whenStable();
    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.textContent).toContain('Corrected Text');
    expect(compiled.textContent).toContain('Source Text');
    expect(compiled.textContent).toContain('Diff Review');
    expect(compiled.textContent).toContain('Final Page');
  });
});
