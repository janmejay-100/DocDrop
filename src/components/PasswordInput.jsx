import React, { useEffect, useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';
/**
 * Password field with an eye button to show/hide what was typed.
 * Visibility resets whenever the field is cleared (for example after
 * unlocking, locking, or a successful password change).
 */
export default function PasswordInput({ value, onChange, placeholder, className = '', required, autoFocus, }) {
    const [visible, setVisible] = useState(false);
    useEffect(() => {
        if (!value)
            setVisible(false);
    }, [value]);
    return (<div className="relative">
      <input type={visible ? 'text' : 'password'} value={value} onChange={onChange} placeholder={placeholder} className={`${className} pr-10`} required={required} autoFocus={autoFocus}/>
      <button type="button" onClick={() => setVisible((current) => !current)} aria-label={visible ? 'Hide password' : 'Show password'} title={visible ? 'Hide password' : 'Show password'} className="docdrop-eye-btn absolute inset-y-0 right-1 flex items-center px-2.5">
        {visible ? <EyeOff size={16}/> : <Eye size={16}/>}
      </button>
    </div>);
}
