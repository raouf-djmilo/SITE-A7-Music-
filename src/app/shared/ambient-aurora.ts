import {ChangeDetectionStrategy, Component} from '@angular/core';

@Component({
  selector: 'app-ambient-aurora',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div
      class="pointer-events-none fixed inset-0 -z-10 overflow-hidden select-none"
      style="contain: strict;"
      aria-hidden="true"
    >
      <!-- Zero-filter pure radial gradient aurora wash (GPU-friendly, zero blur overdraw lag) -->
      <div
        class="absolute inset-0 transition-opacity duration-500"
        style="background:
          radial-gradient(620px circle at 12% 8%, var(--aurora-1) 0%, transparent 65%),
          radial-gradient(580px circle at 88% 16%, var(--aurora-2) 0%, transparent 65%),
          radial-gradient(740px circle at 50% 94%, var(--aurora-3) 0%, transparent 68%);"
      ></div>
    </div>
  `,
})
export class AmbientAurora {}
