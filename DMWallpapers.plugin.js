/**
 * @name DMWallpapers
 * @author Wahab
 * @authorId 561902769783701535
 * @version 1.0.0
 * @description Give every direct message and group DM its own locally stored wallpaper.
 * @invite wgs
 * @website https://github.com/Wahab/DMWallpapers
 * @source https://github.com/Wahab/DMWallpapers/blob/main/DMWallpapers.plugin.js
 */

module.exports = class DMWallpapers {
    constructor() {
        this.name = "DMWallpapers";
        this.version = "1.2.1";
        this.api = new BdApi(this.name);

        this.settingsKey = "channelSettings";
        this.styleId = "styles";
        this.maxImageBytes = 20 * 1024 * 1024;
        this.acceptedImageTypes = new Set([
            "image/png",
            "image/jpeg",
            "image/webp",
            "image/gif"
        ]);

        this.defaults = Object.freeze({
            schemaVersion: 2,
            enabled: true,
            hasImage: false,
            opacity: 78,
            dim: 38,
            blur: 0,
            brightness: 100,
            saturation: 100,
            fit: "cover",
            position: "center center",
            overlayColor: "#000000",
            glass: true,
            glassStrength: 78
        });

        this.validFits = new Set(["cover", "contain", "auto"]);
        this.validPositions = new Set([
            "center center",
            "center top",
            "center bottom",
            "left center",
            "right center"
        ]);

        this.started = false;
        this.storage = null;
        this.channelSettings = {};
        this.selectedChannelStore = null;
        this.channelStore = null;
        this.removeChannelListener = null;
        this.observer = null;
        this.toolbarButton = null;
        this.decoratedHost = null;
        this.activeChannelId = null;
        this.activeObjectUrl = null;
        this.loadGeneration = 0;
        this.refreshFrame = null;
        this.pendingImageReload = false;
        this.saveTimer = null;

        this.onSelectedChannelChange = this.onSelectedChannelChange.bind(this);
    }

    async start() {
        if (this.started) return;
        this.started = true;

        const {Data, Logger, UI, Webpack} = this.api;
        const stored = this.safeDataLoad(Data, this.settingsKey);
        const legacy = this.safeDataLoad(Data, "DMW_Settings") ?? this.safeDataLoad(Data, "configs");
        this.channelSettings = this.readStoredSettings(stored ?? legacy);
        if (!stored && legacy) Data.save(this.settingsKey, this.channelSettings);
        this.storage = new WallpaperStorage("DMWallpapersStorage");

        try {
            await this.storage.open();
        } catch (error) {
            Logger.error("Could not open wallpaper storage.", error);
            UI.showToast("DMWallpapers could not open local image storage.", {type: "error"});
        }

        this.selectedChannelStore = Webpack.getStore("SelectedChannelStore");
        this.channelStore = Webpack.getStore("ChannelStore");

        if (!this.selectedChannelStore || !this.channelStore) {
            Logger.error("Required Discord stores were not found.");
            UI.showToast("DMWallpapers could not find Discord's channel stores.", {type: "error"});
            this.stop();
            return;
        }

        this.injectStyles();
        this.attachChannelListener();
        this.startObserver();
        this.scheduleRefresh(true);
        Logger.info(`Started v${this.version}.`);
    }

    stop() {
        if (!this.started) return;
        this.started = false;
        this.loadGeneration++;

        if (this.refreshFrame !== null) {
            cancelAnimationFrame(this.refreshFrame);
            this.refreshFrame = null;
        }

        if (this.saveTimer !== null) {
            clearTimeout(this.saveTimer);
            this.saveTimer = null;
        }

        this.flushSettings();
        this.removeChannelListener?.();
        this.removeChannelListener = null;
        this.observer?.disconnect();
        this.observer = null;
        this.removeToolbarButton();
        this.clearAppearance();
        this.storage?.close();
        this.storage = null;
        this.api.DOM.removeStyle(this.styleId);
        this.api.Logger.info("Stopped.");
    }

    attachChannelListener() {
        const store = this.selectedChannelStore;
        const unsubscribe = store?.addChangeListener?.(this.onSelectedChannelChange);

        if (typeof unsubscribe === "function") {
            this.removeChannelListener = unsubscribe;
            return;
        }

        if (typeof store?.removeChangeListener === "function") {
            this.removeChannelListener = () => store.removeChangeListener(this.onSelectedChannelChange);
        }
    }

    onSelectedChannelChange() {
        this.scheduleRefresh(true);
    }

    startObserver() {
        this.observer = new MutationObserver(() => this.scheduleRefresh(false));
        this.observer.observe(document.body, {childList: true, subtree: true});
    }

    scheduleRefresh(reloadImage = false) {
        if (!this.started) return;
        this.pendingImageReload ||= reloadImage;

        if (this.refreshFrame !== null) return;
        this.refreshFrame = requestAnimationFrame(() => {
            this.refreshFrame = null;
            const shouldReloadImage = this.pendingImageReload;
            this.pendingImageReload = false;
            void this.refresh(shouldReloadImage);
        });
    }

    async refresh(reloadImage) {
        if (!this.started) return;

        const channelId = this.getSelectedPrivateChannelId();
        this.ensureToolbarButton(channelId);

        if (!channelId) {
            this.activeChannelId = null;
            this.loadGeneration++;
            this.clearAppearance();
            return;
        }

        const channelChanged = channelId !== this.activeChannelId;
        this.activeChannelId = channelId;

        if (channelChanged) {
            this.replaceActiveObjectUrl(null);
            if (this.decoratedHost) this.resetHost(this.decoratedHost);
        }

        if (channelChanged || reloadImage) {
            await this.loadWallpaperForChannel(channelId);
            return;
        }

        this.applyAppearance(channelId);
    }

    getSelectedPrivateChannelId() {
        const store = this.selectedChannelStore;
        const channelId =
            store?.getChannelId?.() ??
            store?.getCurrentlySelectedChannelId?.() ??
            store?.getMostRecentSelectedTextChannelId?.();

        if (!channelId) return null;
        const channel = this.channelStore?.getChannel?.(channelId);
        return this.isPrivateChannel(channel) ? channelId : null;
    }

    isPrivateChannel(channel) {
        if (!channel) return false;
        if (typeof channel.isDM === "function" && channel.isDM()) return true;
        if (typeof channel.isGroupDM === "function" && channel.isGroupDM()) return true;
        return channel.type === 1 || channel.type === 3 || channel.type === "DM" || channel.type === "GROUP_DM";
    }

    findChatHost() {
        const messageList = document.querySelector('[data-list-id="chat-messages"]');
        if (!messageList) return null;

        return (
            messageList.closest('main[class*="chat_"]') ??
            messageList.closest('[class*="chat_"]') ??
            messageList.closest("main")
        );
    }

    findToolbar() {
        const chatHost = this.findChatHost();
        if (!chatHost) return null;

        return (
            chatHost.querySelector('[class*="toolbar_"]') ??
            chatHost.querySelector('[role="toolbar"]')
        );
    }

    ensureToolbarButton(channelId) {
        if (!channelId) {
            this.removeToolbarButton();
            return;
        }

        const toolbar = this.findToolbar();
        if (!toolbar) return;

        if (!this.toolbarButton) this.toolbarButton = this.createToolbarButton();
        if (this.toolbarButton.parentElement !== toolbar) toolbar.prepend(this.toolbarButton);
    }

    createToolbarButton() {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "dmw-toolbar-button";
        button.setAttribute("aria-label", "Edit DM wallpaper");
        button.title = "Edit DM wallpaper";
        button.innerHTML = `
            <svg aria-hidden="true" width="24" height="24" viewBox="0 0 24 24" fill="currentColor">
                <path d="M4 3a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2H4Zm0 2h16v9.17l-3.59-3.58a2 2 0 0 0-2.82 0L6 18.17l-2-2V5Zm3.5 2A2.5 2.5 0 1 0 7.5 12a2.5 2.5 0 0 0 0-5Z"/>
            </svg>
        `;
        button.addEventListener("click", () => {
            const channelId = this.getSelectedPrivateChannelId();
            if (channelId) this.openEditor(channelId);
        });
        return button;
    }

    removeToolbarButton() {
        this.toolbarButton?.remove();
    }

    async loadWallpaperForChannel(channelId) {
        const generation = ++this.loadGeneration;
        const settings = this.getSettings(channelId);

        if (!settings.hasImage || !this.storage?.isAvailable) {
            if (generation !== this.loadGeneration) return;
            this.replaceActiveObjectUrl(null);
            this.applyAppearance(channelId);
            return;
        }

        try {
            const record = await this.storage.get(channelId);
            if (generation !== this.loadGeneration || channelId !== this.activeChannelId || !this.started) return;

            if (!record?.blob) {
                this.updateSettings(channelId, {...settings, hasImage: false, enabled: false}, false);
                this.replaceActiveObjectUrl(null);
                this.applyAppearance(channelId);
                this.queueSettingsSave();
                return;
            }

            const nextUrl = URL.createObjectURL(record.blob);
            if (generation !== this.loadGeneration || channelId !== this.activeChannelId || !this.started) {
                URL.revokeObjectURL(nextUrl);
                return;
            }

            this.replaceActiveObjectUrl(nextUrl);
            this.applyAppearance(channelId);
        } catch (error) {
            if (generation !== this.loadGeneration) return;
            this.api.Logger.error(`Could not load wallpaper for channel ${channelId}.`, error);
            this.replaceActiveObjectUrl(null);
            this.applyAppearance(channelId);
        }
    }

    replaceActiveObjectUrl(nextUrl) {
        const previousUrl = this.activeObjectUrl;
        this.activeObjectUrl = nextUrl;
        if (previousUrl && previousUrl !== nextUrl) URL.revokeObjectURL(previousUrl);
    }

    applyAppearance(channelId) {
        if (!this.started || channelId !== this.activeChannelId) return;
        const host = this.findChatHost();
        if (!host) return;

        if (this.decoratedHost && this.decoratedHost !== host) this.resetHost(this.decoratedHost);
        this.decoratedHost = host;

        const settings = this.getSettings(channelId);
        const active = Boolean(settings.enabled && settings.hasImage && this.activeObjectUrl);

        host.classList.toggle("dmw-chat-host", active);
        host.classList.toggle("dmw-glass", active && settings.glass);

        if (!active) {
            this.clearHostVariables(host);
            return;
        }

        host.style.setProperty("--dmw-image", `url("${this.activeObjectUrl}")`);
        host.style.setProperty("--dmw-opacity", String(settings.opacity / 100));
        host.style.setProperty("--dmw-dim", String(settings.dim / 100));
        host.style.setProperty("--dmw-blur", `${settings.blur}px`);
        host.style.setProperty("--dmw-brightness", String(settings.brightness / 100));
        host.style.setProperty("--dmw-saturation", String(settings.saturation / 100));
        host.style.setProperty("--dmw-fit", settings.fit);
        host.style.setProperty("--dmw-position", settings.position);
        host.style.setProperty("--dmw-overlay", settings.overlayColor);
        host.style.setProperty("--dmw-glass-strength", `${settings.glassStrength}%`);
    }

    clearAppearance() {
        this.loadGeneration++;
        if (this.decoratedHost) this.resetHost(this.decoratedHost);
        this.decoratedHost = null;
        this.replaceActiveObjectUrl(null);
    }

    resetHost(host) {
        host.classList.remove("dmw-chat-host", "dmw-glass");
        this.clearHostVariables(host);
    }

    clearHostVariables(host) {
        for (const name of [
            "--dmw-image",
            "--dmw-opacity",
            "--dmw-dim",
            "--dmw-blur",
            "--dmw-brightness",
            "--dmw-saturation",
            "--dmw-fit",
            "--dmw-position",
            "--dmw-overlay",
            "--dmw-glass-strength"
        ]) {
            host.style.removeProperty(name);
        }
    }

    safeDataLoad(Data, key) {
        try {
            const value = Data.load(key);
            return value && typeof value === "object" && !Array.isArray(value) ? value : null;
        } catch (error) {
            this.api.Logger.warn(`Could not read stored data for ${key}.`, error);
            return null;
        }
    }

    readStoredSettings(value) {
        if (!value || typeof value !== "object" || Array.isArray(value)) return {};
        const result = {};

        for (const [channelId, settings] of Object.entries(value)) {
            if (!/^\d+$/.test(channelId)) continue;
            result[channelId] = this.normalizeSettings(settings);
        }

        return result;
    }

    getSettings(channelId) {
        return this.normalizeSettings(this.channelSettings[channelId]);
    }

    normalizeSettings(value) {
        const settings = value && typeof value === "object" && !Array.isArray(value) ? value : {};
        return {
            schemaVersion: this.defaults.schemaVersion,
            enabled: typeof settings.enabled === "boolean" ? settings.enabled : this.defaults.enabled,
            hasImage: typeof settings.hasImage === "boolean" ? settings.hasImage : this.defaults.hasImage,
            opacity: this.clamp(settings.opacity, 0, 100, this.defaults.opacity),
            dim: this.clamp(settings.dim, 0, 100, this.defaults.dim),
            blur: this.clamp(settings.blur, 0, 30, this.defaults.blur),
            brightness: this.clamp(settings.brightness, 25, 200, this.defaults.brightness),
            saturation: this.clamp(settings.saturation, 0, 200, this.defaults.saturation),
            fit: this.validFits.has(settings.fit) ? settings.fit : this.defaults.fit,
            position: this.validPositions.has(settings.position) ? settings.position : this.defaults.position,
            overlayColor: this.normalizeHex(settings.overlayColor, this.defaults.overlayColor),
            glass: typeof settings.glass === "boolean" ? settings.glass : this.defaults.glass,
            glassStrength: this.clamp(settings.glassStrength, 0, 100, this.defaults.glassStrength)
        };
    }

    clamp(value, min, max, fallback) {
        return Number.isFinite(value) ? Math.min(Math.max(value, min), max) : fallback;
    }

    normalizeHex(value, fallback) {
        return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value) ? value : fallback;
    }

    updateSettings(channelId, nextSettings, persist = true) {
        const normalized = this.normalizeSettings(nextSettings);
        this.channelSettings[channelId] = normalized;

        if (persist) this.queueSettingsSave();
        if (channelId === this.activeChannelId) this.applyAppearance(channelId);
        return normalized;
    }

    queueSettingsSave() {
        if (this.saveTimer !== null) clearTimeout(this.saveTimer);
        this.saveTimer = setTimeout(() => {
            this.saveTimer = null;
            this.flushSettings();
        }, 180);
    }

    flushSettings() {
        if (!this.channelSettings || !this.api) return;
        try {
            this.api.Data.save(this.settingsKey, this.channelSettings);
        } catch (error) {
            this.api.Logger.error("Could not save settings.", error);
        }
    }

    async setWallpaperImage(channelId, file) {
        if (!this.storage?.isAvailable) throw new Error("Image storage is unavailable.");
        if (!(file instanceof Blob)) throw new TypeError("The selected file is invalid.");
        if (!this.acceptedImageTypes.has(file.type)) throw new Error("Unsupported image format.");
        if (file.size <= 0) throw new Error("The selected image is empty.");
        if (file.size > this.maxImageBytes) throw new Error("Image must be smaller than 20 MB.");

        await this.storage.put(channelId, file);
        const next = this.updateSettings(channelId, {
            ...this.getSettings(channelId),
            hasImage: true,
            enabled: true
        });
        this.scheduleRefresh(true);
        return next;
    }

    async removeWallpaperImage(channelId) {
        if (!this.storage?.isAvailable) throw new Error("Image storage is unavailable.");
        await this.storage.remove(channelId);

        const next = this.updateSettings(channelId, {
            ...this.getSettings(channelId),
            hasImage: false,
            enabled: false
        });

        if (channelId === this.activeChannelId) {
            this.replaceActiveObjectUrl(null);
            this.applyAppearance(channelId);
        }

        return next;
    }

    resetChannelSettings(channelId) {
        const current = this.getSettings(channelId);
        return this.updateSettings(channelId, {
            ...this.defaults,
            hasImage: current.hasImage,
            enabled: current.hasImage
        });
    }

    openEditor(channelId) {
        if (!this.storage?.isAvailable) {
            this.api.UI.showToast("Local image storage is unavailable.", {type: "error"});
            return;
        }

        const React = this.api.React;
        this.api.UI.showConfirmationModal(
            "DM Wallpaper",
            React.createElement(WallpaperEditor, {plugin: this, channelId}),
            {
                confirmText: "Done",
                cancelText: "Close"
            }
        );
    }

    injectStyles() {
        this.api.DOM.addStyle(this.styleId, `
            .dmw-chat-host {
                position: relative !important;
                isolation: isolate;
                overflow: hidden;
            }

            .dmw-chat-host::before,
            .dmw-chat-host::after {
                content: "";
                position: absolute;
                pointer-events: none;
                z-index: 0;
            }

            .dmw-chat-host::before {
                inset: -24px;
                background-image: var(--dmw-image);
                background-size: var(--dmw-fit, cover);
                background-position: var(--dmw-position, center center);
                background-repeat: no-repeat;
                opacity: var(--dmw-opacity, .78);
                filter: blur(var(--dmw-blur, 0px)) brightness(var(--dmw-brightness, 1)) saturate(var(--dmw-saturation, 1));
                transition: opacity 180ms ease, filter 180ms ease;
            }

            .dmw-chat-host::after {
                inset: 0;
                background: var(--dmw-overlay, #000000);
                opacity: var(--dmw-dim, .38);
                transition: opacity 180ms ease, background-color 180ms ease;
            }

            .dmw-chat-host > * {
                position: relative;
                z-index: 1;
            }

            .dmw-chat-host,
            .dmw-chat-host [class*="chatContent_"],
            .dmw-chat-host [class*="messagesWrapper_"],
            .dmw-chat-host [data-list-id="chat-messages"] {
                background-color: transparent !important;
            }

            .dmw-chat-host.dmw-glass [class*="channelTextArea_"] [class*="scrollableContainer_"],
            .dmw-chat-host.dmw-glass [class*="channelTextArea_"] {
                background: color-mix(in srgb, var(--background-secondary) var(--dmw-glass-strength, 78%), transparent) !important;
                backdrop-filter: blur(16px) saturate(125%);
                -webkit-backdrop-filter: blur(16px) saturate(125%);
            }

            .dmw-toolbar-button {
                display: flex;
                align-items: center;
                justify-content: center;
                width: 32px;
                height: 32px;
                padding: 4px;
                margin: 0 2px;
                border: 0;
                border-radius: 4px;
                color: var(--interactive-normal);
                background: transparent;
                cursor: pointer;
            }

            .dmw-toolbar-button:hover {
                color: var(--interactive-hover);
                background: var(--background-modifier-hover);
            }

            .dmw-toolbar-button:focus-visible {
                outline: 2px solid var(--brand-500, #5865f2);
                outline-offset: 2px;
            }

            .dmw-editor,
            .dmw-editor * {
                box-sizing: border-box;
            }

            .dmw-editor {
                display: flex;
                flex-direction: column;
                gap: 14px;
                width: 100%;
                min-width: 0;
                max-width: 100%;
                padding: 4px 4px 0 0;
                overflow-x: hidden;
                color: var(--text-normal);
            }

            .dmw-editor-actions {
                display: flex;
                flex-wrap: wrap;
                align-items: stretch;
                justify-content: flex-start;
                gap: 8px;
                width: 100%;
                min-width: 0;
            }

            .dmw-editor-actions > * {
                flex: 1 1 120px;
                min-width: 0;
            }

            .dmw-editor-row {
                display: grid;
                grid-template-columns: minmax(0, 1fr) auto;
                align-items: center;
                gap: 12px;
                width: 100%;
                min-width: 0;
            }

            .dmw-editor-row > :first-child {
                min-width: 0;
                overflow-wrap: anywhere;
            }

            .dmw-editor-row input[type="checkbox"] {
                flex: 0 0 auto;
            }

            .dmw-editor-control {
                display: flex;
                flex-direction: column;
                gap: 7px;
                width: 100%;
                min-width: 0;
            }

            .dmw-editor-label {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 12px;
                width: 100%;
                min-width: 0;
                font-weight: 600;
            }

            .dmw-editor-label > :first-child {
                min-width: 0;
                overflow-wrap: anywhere;
            }

            .dmw-editor-value {
                flex: 0 0 auto;
                color: var(--text-muted);
                font-variant-numeric: tabular-nums;
            }

            .dmw-editor input[type="range"] {
                display: block;
                width: 100%;
                min-width: 0;
                max-width: 100%;
                margin: 0;
            }

            .dmw-editor select,
            .dmw-editor input[type="color"] {
                min-height: 34px;
                max-width: 100%;
                border: 1px solid var(--background-modifier-accent);
                border-radius: 4px;
                color: var(--text-normal);
                background: var(--input-background, var(--background-tertiary));
            }

            .dmw-editor select {
                width: 160px;
                min-width: 0;
            }

            .dmw-editor input[type="color"] {
                width: 52px;
                padding: 2px;
            }

            .dmw-editor-button {
                display: inline-flex;
                align-items: center;
                justify-content: center;
                min-height: 34px;
                padding: 7px 12px;
                border: 0;
                border-radius: 4px;
                color: var(--white-500, #fff);
                background: var(--brand-500, #5865f2);
                font-weight: 600;
                line-height: 1.2;
                text-align: center;
                white-space: normal;
                cursor: pointer;
            }

            .dmw-editor-button.danger {
                background: var(--button-danger-background, #da373c);
            }

            .dmw-editor-button.secondary {
                color: var(--text-normal);
                background: var(--background-modifier-active);
            }

            .dmw-editor-button:disabled {
                opacity: .5;
                cursor: not-allowed;
            }

            .dmw-editor-note {
                color: var(--text-muted);
                font-size: 12px;
                line-height: 1.4;
            }
        `);
    }
};

class WallpaperStorage {
    constructor(databaseName) {
        this.databaseName = databaseName;
        this.db = null;
        this.isAvailable = false;
    }

    open() {
        if (this.db) return Promise.resolve();

        return new Promise((resolve, reject) => {
            const request = indexedDB.open(this.databaseName, 1);

            request.onupgradeneeded = () => {
                const db = request.result;
                if (!db.objectStoreNames.contains("images")) {
                    db.createObjectStore("images", {keyPath: "id"});
                }
            };

            request.onsuccess = () => {
                this.db = request.result;
                this.isAvailable = true;
                this.db.onversionchange = () => this.close();
                resolve();
            };

            request.onerror = () => reject(request.error ?? new Error("IndexedDB could not be opened."));
            request.onblocked = () => reject(new Error("IndexedDB upgrade was blocked."));
        });
    }

    get(id) {
        if (!this.db) return Promise.resolve(null);

        return new Promise((resolve, reject) => {
            let settled = false;
            const transaction = this.db.transaction("images", "readonly");
            const request = transaction.objectStore("images").get(id);

            request.onsuccess = () => {
                settled = true;
                resolve(request.result ?? null);
            };

            request.onerror = () => {
                settled = true;
                reject(request.error ?? new Error("Wallpaper lookup failed."));
            };

            transaction.onabort = () => {
                if (!settled) reject(transaction.error ?? new Error("Wallpaper lookup was aborted."));
            };
        });
    }

    put(id, blob) {
        if (!this.db) return Promise.reject(new Error("Wallpaper storage is not open."));

        return new Promise((resolve, reject) => {
            const transaction = this.db.transaction("images", "readwrite");
            transaction.objectStore("images").put({id, blob, updatedAt: Date.now()});
            transaction.oncomplete = () => resolve();
            transaction.onerror = () => reject(transaction.error ?? new Error("Wallpaper save failed."));
            transaction.onabort = () => reject(transaction.error ?? new Error("Wallpaper save was aborted."));
        });
    }

    remove(id) {
        if (!this.db) return Promise.reject(new Error("Wallpaper storage is not open."));

        return new Promise((resolve, reject) => {
            const transaction = this.db.transaction("images", "readwrite");
            transaction.objectStore("images").delete(id);
            transaction.oncomplete = () => resolve();
            transaction.onerror = () => reject(transaction.error ?? new Error("Wallpaper removal failed."));
            transaction.onabort = () => reject(transaction.error ?? new Error("Wallpaper removal was aborted."));
        });
    }

    close() {
        this.db?.close();
        this.db = null;
        this.isAvailable = false;
    }
}

function WallpaperEditor({plugin, channelId}) {
    const React = plugin.api.React;
    const {UI, Logger} = plugin.api;
    const [settings, setSettings] = React.useState(() => plugin.getSettings(channelId));
    const [busy, setBusy] = React.useState(false);

    const change = React.useCallback((key, value) => {
        setSettings(previous => {
            const next = plugin.updateSettings(channelId, {...previous, [key]: value});
            return next;
        });
    }, [channelId, plugin]);

    const upload = React.useCallback(async event => {
        const input = event.currentTarget;
        const file = input.files?.[0];
        if (!file) return;

        setBusy(true);
        try {
            const next = await plugin.setWallpaperImage(channelId, file);
            setSettings(next);
            UI.showToast("Wallpaper saved.", {type: "success"});
        } catch (error) {
            Logger.error("Could not save wallpaper.", error);
            UI.showToast(error?.message || "Could not save the wallpaper.", {type: "error"});
        } finally {
            input.value = "";
            setBusy(false);
        }
    }, [channelId, plugin, UI, Logger]);

    const remove = React.useCallback(async () => {
        setBusy(true);
        try {
            const next = await plugin.removeWallpaperImage(channelId);
            setSettings(next);
            UI.showToast("Wallpaper removed.", {type: "success"});
        } catch (error) {
            Logger.error("Could not remove wallpaper.", error);
            UI.showToast(error?.message || "Could not remove the wallpaper.", {type: "error"});
        } finally {
            setBusy(false);
        }
    }, [channelId, plugin, UI, Logger]);

    const reset = React.useCallback(() => {
        setSettings(plugin.resetChannelSettings(channelId));
        UI.showToast("Wallpaper settings reset.", {type: "success"});
    }, [channelId, plugin, UI]);

    const slider = (label, key, min, max, suffix = "") => React.createElement(
        "div",
        {className: "dmw-editor-control", key},
        React.createElement(
            "div",
            {className: "dmw-editor-label"},
            React.createElement("span", null, label),
            React.createElement("span", {className: "dmw-editor-value"}, `${settings[key]}${suffix}`)
        ),
        React.createElement("input", {
            type: "range",
            min,
            max,
            value: settings[key],
            onChange: event => change(key, Number(event.currentTarget.value))
        })
    );

    return React.createElement(
        "div",
        {className: "dmw-editor"},
        React.createElement(
            "div",
            {className: "dmw-editor-actions"},
            React.createElement(
                "label",
                {className: "dmw-editor-button", "aria-disabled": busy},
                busy ? "Processing…" : settings.hasImage ? "Replace image" : "Choose image",
                React.createElement("input", {
                    type: "file",
                    hidden: true,
                    disabled: busy,
                    accept: [...plugin.acceptedImageTypes].join(","),
                    onChange: upload
                })
            ),
            settings.hasImage && React.createElement(
                "button",
                {type: "button", className: "dmw-editor-button danger", disabled: busy, onClick: remove},
                "Remove"
            ),
            React.createElement(
                "button",
                {type: "button", className: "dmw-editor-button secondary", disabled: busy, onClick: reset},
                "Reset settings"
            )
        ),
        React.createElement(
            "div",
            {className: "dmw-editor-row"},
            React.createElement("span", null, "Enable wallpaper"),
            React.createElement("input", {
                type: "checkbox",
                checked: settings.enabled,
                disabled: !settings.hasImage,
                onChange: event => change("enabled", event.currentTarget.checked)
            })
        ),
        React.createElement(
            "div",
            {className: "dmw-editor-row"},
            React.createElement("span", null, "Glass message box"),
            React.createElement("input", {
                type: "checkbox",
                checked: settings.glass,
                onChange: event => change("glass", event.currentTarget.checked)
            })
        ),
        slider("Image opacity", "opacity", 0, 100, "%"),
        slider("Dark overlay", "dim", 0, 100, "%"),
        slider("Blur", "blur", 0, 30, "px"),
        slider("Brightness", "brightness", 25, 200, "%"),
        slider("Saturation", "saturation", 0, 200, "%"),
        slider("Glass strength", "glassStrength", 0, 100, "%"),
        React.createElement(
            "div",
            {className: "dmw-editor-row"},
            React.createElement("label", {htmlFor: "dmw-fit"}, "Image fit"),
            React.createElement(
                "select",
                {id: "dmw-fit", value: settings.fit, onChange: event => change("fit", event.currentTarget.value)},
                React.createElement("option", {value: "cover"}, "Cover"),
                React.createElement("option", {value: "contain"}, "Contain"),
                React.createElement("option", {value: "auto"}, "Original size")
            )
        ),
        React.createElement(
            "div",
            {className: "dmw-editor-row"},
            React.createElement("label", {htmlFor: "dmw-position"}, "Image position"),
            React.createElement(
                "select",
                {id: "dmw-position", value: settings.position, onChange: event => change("position", event.currentTarget.value)},
                React.createElement("option", {value: "center center"}, "Center"),
                React.createElement("option", {value: "center top"}, "Top"),
                React.createElement("option", {value: "center bottom"}, "Bottom"),
                React.createElement("option", {value: "left center"}, "Left"),
                React.createElement("option", {value: "right center"}, "Right")
            )
        ),
        React.createElement(
            "div",
            {className: "dmw-editor-row"},
            React.createElement("label", {htmlFor: "dmw-overlay"}, "Overlay color"),
            React.createElement("input", {
                id: "dmw-overlay",
                type: "color",
                value: settings.overlayColor,
                onChange: event => change("overlayColor", event.currentTarget.value)
            })
        ),
        React.createElement(
            "div",
            {className: "dmw-editor-note"},
            "Images stay on this device. PNG, JPG, WEBP, and GIF are supported up to 20 MB."
        )
    );
}
