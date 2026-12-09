import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  afterRenderEffect,
  effect,
  input,
  signal,
  viewChild,
} from '@angular/core';
import {MatIconModule} from '@angular/material/icon';

@Component({
  selector: 'app-artwork-img',
  imports: [MatIconModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div
      class="relative w-full h-full overflow-hidden select-none"
      [class]="containerClass()"
      [style.background-color]="bgTint()"
    >
      @if (src() && !errored()) {
        @if (!loaded()) {
          <div class="a7-shimmer absolute inset-0 pointer-events-none" aria-hidden="true"></div>
        }
        <img
          #imgEl
          [src]="src()"
          [alt]="alt()"
          [attr.loading]="eager() ? 'eager' : 'lazy'"
          decoding="async"
          referrerpolicy="no-referrer"
          (load)="onLoad()"
          (error)="onError()"
          class="w-full h-full object-cover transition-opacity duration-300 ease-out"
          [class.opacity-100]="loaded()"
          [class.opacity-0]="!loaded()"
          [class.scale-[1.34]]="letterboxed()"
          [class]="imgClass()"
        />
      } @else {
        <div
          class="w-full h-full flex items-center justify-center bg-gradient-to-br from-black/15 to-black/35 dark:from-white/10 dark:to-white/5"
        >
          <mat-icon class="!text-[28px] !w-[28px] !h-[28px] opacity-45">{{ fallbackIcon() }}</mat-icon>
        </div>
      }
    </div>
  `,
})
export class ArtworkImg {
  readonly src = input<string>('');
  readonly alt = input<string>('');
  readonly fallbackColor = input<string>('');
  readonly containerClass = input<string>('');
  readonly imgClass = input<string>('');
  readonly letterboxed = input<boolean>(false);
  readonly fallbackIcon = input<string>('music_note');
  readonly eager = input<boolean>(false);

  private readonly imgRef = viewChild<ElementRef<HTMLImageElement>>('imgEl');
  readonly loaded = signal(false);
  readonly errored = signal(false);

  constructor() {
    effect(() => {
      // Reset progressive state cleanly whenever src changes
      const url = this.src();
      this.errored.set(!url);
      this.loaded.set(false);
    });

    afterRenderEffect(() => {
      const el = this.imgRef()?.nativeElement;
      if (el && el.complete && el.naturalWidth > 0 && !this.loaded()) {
        this.loaded.set(true);
        this.errored.set(false);
      }
    });
  }

  bgTint(): string {
    const col = this.fallbackColor().trim();
    if (col && col.startsWith('#')) {
      return `${col}22`;
    }
    return 'rgba(120, 120, 128, 0.14)';
  }

  onLoad(): void {
    this.loaded.set(true);
    this.errored.set(false);
  }

  onError(): void {
    this.errored.set(true);
    this.loaded.set(false);
  }
}
