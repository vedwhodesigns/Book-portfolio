// The side panel, the pop-up and the on/off switch. Kept apart from ui.jsx so Home and Comments open without them.
import { Dialog } from '@astryxdesign/core/Dialog';
import { Drawer as AxDrawer } from '@astryxdesign/core/Drawer';
import { Switch } from '@astryxdesign/core/Switch';
import { Btn, Icon, textOf } from './ui.jsx';

/** A panel from the right (full screen on a phone) with its title and buttons always in view. */
export function Drawer({ onClose, title, children, foot }) {
  return (
    <AxDrawer isOpen onOpenChange={(open) => { if (!open) onClose(); }} label={textOf(title).trim() || 'Details'} side="end" width={520} padding={0} experimental={{ isFullWidthOnMobile: true }}>
      <div className="drawer-in">
        <div className="drawer-head">
          <div className="grow">{title}</div>
          <Btn kind="ghost" iconOnly onClick={onClose} aria-label="Close"><Icon name="x" /></Btn>
        </div>
        <div className="drawer-body">{children}</div>
        {foot && <div className="drawer-foot">{foot}</div>}
      </div>
    </AxDrawer>
  );
}

export function Modal({ onClose, label = 'Details', children }) {
  return <Dialog isOpen onOpenChange={(open) => { if (!open) onClose(); }} aria-label={label} width={560} padding={4}>{children}</Dialog>;
}

/** On or off, saved straight away. */
export function Toggle({ checked, onChange, label, hint, disabled }) {
  return <Switch className="toggle" label={label} description={hint} value={!!checked} onChange={(v) => onChange(v)} isDisabled={!!disabled} />;
}
