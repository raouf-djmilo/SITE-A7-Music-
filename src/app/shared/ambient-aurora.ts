import {ChangeDetectionStrategy, Component} from '@angular/core';

@Component({
  selector: 'app-ambient-aurora',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div
      class="pointer-events-none fixed inset-0 -z-10 overflow-hidden select-none"
      style="contain: strict; transform: translateZ(0);"
      aria-hidden="true"
    >
      <!-- Compositor-isolated radial gradient wash: zero blur filter, zero repaint during scroll -->
      <div
        class="absolute inset-0"
        style="background:
          radial-gradient(640px circle at 12% 8%, var(--aurora-1) 0%, transparent 66%),
          radial-gradient(600px circle at 88% 14%, var(--aurora-2) 0%, transparent 66%),
          radial-gradient(760px circle at 50% 94%, var(--aurora-3) 0%, transparent 68%);"
      ></div>
    </div>
  `,
})
export class AmbientAurora {}
