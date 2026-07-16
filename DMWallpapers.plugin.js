/**
 * @name DMWallpapers
 * @author Wahab
 * @authorId 561902769783701535
 * @version 1.0.0
 * @description Give every direct message and group DM its own locally stored wallpaper.
 */

/*
 * Copyright (c) 2026 Wahab
 * Licensed under the MIT License.
 */

module.exports = class DMWallpapers {
    constructor() {
        this.name = "DMWallpapers";
        this.styleId = "dmw-styles";

        this.dbName = "DMWallpapersStorage";
        this.dbVersion = 1;
        this.imageStore = "images";

        this.maxFileBytes =
            20 * 1024 * 1024;

        this.db = null;
        this.started = false;

        this.refreshFrame = null;
        this.refreshGeneration = 0;

        this.ChannelStore = null;
        this.SelectedChannelStore = null;
        this.UserStore = null;

        this.channelListener = null;

        this.cancelWaitForChat = null;
        this.cancelRootWatch = null;
        this.cancelButtonWatch = null;

        this.currentChannel = null;
        this.currentRoot = null;
        this.currentButton = null;
        this.currentBackground = null;
        this.currentImageUrl = null;

        this.modal = null;
        this.modalKeyHandler = null;
        this.modalPasteHandler = null;
        this.modalPreviewUrl = null;

        this.configs = {};
        this.legacyWallpapers = null;

        this.defaults = {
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
            glassStrength: 78,

            imageName: "",
            imageType: "",
            imageSize: 0,
            updatedAt: 0
        };
    }

    async start() {
        try {
            this.started = true;

            this.ChannelStore =
                BdApi.Webpack.getStore(
                    "ChannelStore"
                );

            this.SelectedChannelStore =
                BdApi.Webpack.getStore(
                    "SelectedChannelStore"
                );

            this.UserStore =
                BdApi.Webpack.getStore(
                    "UserStore"
                );

            if (
                !this.ChannelStore ||
                !this.SelectedChannelStore
            ) {
                throw new Error(
                    "Required Discord channel stores could not be found."
                );
            }

            this.configs =
                BdApi.Data.load(
                    this.name,
                    "configs"
                ) || {};

            /*
             * Reads wallpapers from the old
             * ChatWallpaperPerPerson plugin.
             *
             * Wallpapers are migrated automatically
             * when their private DM is opened.
             */
            this.legacyWallpapers =
                BdApi.Data.load(
                    "ChatWallpaperPerPerson",
                    "wallpapers"
                ) || {};

            BdApi.DOM.addStyle(
                this.styleId,
                this.css()
            );

            this.db =
                await this.openDatabase();

            if (!this.started) {
                return;
            }

            this.channelListener = () =>
                this.scheduleRefresh();

            this.SelectedChannelStore
                .addChangeListener?.(
                    this.channelListener
                );

            this.scheduleRefresh();

            BdApi.UI.showToast(
                "DM Wallpapers enabled",
                {
                    type: "success"
                }
            );
        }
        catch (error) {
            console.error(
                `[${this.name}] Failed to start`,
                error
            );

            this.stop();

            BdApi.UI.alert(
                "DMWallpapers",
                `The plugin could not start.\n\n${
                    error?.message ||
                    String(error)
                }`
            );
        }
    }

    stop() {
        this.started = false;

        this.refreshGeneration++;

        if (this.channelListener) {
            this.SelectedChannelStore
                ?.removeChangeListener?.(
                    this.channelListener
                );
        }

        this.channelListener = null;

        cancelAnimationFrame(
            this.refreshFrame
        );

        this.refreshFrame = null;

        this.cancelPendingWatchers();

        this.closeModal({
            restore: false
        });

        this.unmountCurrent({
            revokeImage: true
        });

        try {
            this.db?.close?.();
        }
        catch (_) {}

        this.db = null;

        BdApi.DOM.removeStyle(
            this.styleId
        );
    }

    scheduleRefresh() {
        if (!this.started) {
            return;
        }

        cancelAnimationFrame(
            this.refreshFrame
        );

        this.refreshFrame =
            requestAnimationFrame(() => {
                this.refreshFrame = null;

                void this.refresh();
            });
    }

    async refresh() {
        const generation =
            ++this.refreshGeneration;

        const channelInfo =
            this.getCurrentPrivateChannel();

        if (!channelInfo) {
            this.closeModal({
                restore: false
            });

            this.unmountCurrent({
                revokeImage: true
            });

            this.currentChannel = null;

            return;
        }

        const changed =
            this.currentChannel?.id !==
            channelInfo.id;

        if (changed) {
            this.closeModal({
                restore: false
            });

            this.unmountCurrent({
                revokeImage: true
            });

            this.currentChannel =
                channelInfo;

            await this.migrateLegacyWallpaper(
                channelInfo
            );

            if (
                !this.started ||
                generation !==
                this.refreshGeneration
            ) {
                return;
            }

            await this.loadCurrentImage();

            if (
                !this.started ||
                generation !==
                this.refreshGeneration
            ) {
                return;
            }
        }
        else {
            this.currentChannel =
                channelInfo;
        }

        this.mountWhenReady();
    }

    getCurrentPrivateChannel() {
        const channelId =
            this.SelectedChannelStore
                ?.getChannelId?.();

        const channel =
            channelId
                ? this.ChannelStore
                    ?.getChannel?.(
                        channelId
                    )
                : null;

        if (!channel) {
            return null;
        }

        const type =
            channel.type;

        const isDirectMessage =
            type === 1 ||
            type === "DM";

        const isGroupDirectMessage =
            type === 3 ||
            type === "GROUP_DM";

        if (
            !isDirectMessage &&
            !isGroupDirectMessage
        ) {
            return null;
        }

        const recipients =
            Array.isArray(
                channel.recipients
            )
                ? channel.recipients
                    .filter(Boolean)
                : [];

        const firstRecipient =
            recipients[0];

        const recipientId =
            isDirectMessage
                ? channel
                    .getRecipientId?.() ||
                (
                    typeof firstRecipient ===
                    "string"
                        ? firstRecipient
                        : firstRecipient?.id
                ) ||
                channel.recipientId ||
                null
                : null;

        return {
            id:
                channel.id ||
                channelId,

            channel,

            isDirectMessage,
            isGroupDirectMessage,
            recipientId,

            title:
                this.getChannelTitle(
                    channel,
                    isGroupDirectMessage,
                    recipientId
                )
        };
    }

    getChannelTitle(
        channel,
        isGroupDirectMessage,
        recipientId
    ) {
        if (isGroupDirectMessage) {
            if (
                channel.name?.trim()
            ) {
                return channel
                    .name
                    .trim();
            }

            const names =
                (
                    channel.recipients ||
                    []
                )
                .map(recipient => {
                    if (
                        typeof recipient ===
                        "string"
                    ) {
                        return this.UserStore
                            ?.getUser?.(
                                recipient
                            );
                    }

                    return recipient;
                })
                .filter(Boolean)
                .map(user =>
                    user.globalName ||
                    user.displayName ||
                    user.username
                )
                .filter(Boolean);

            return names.length
                ? names.join(", ")
                : "Group DM";
        }

        const user =
            recipientId
                ? this.UserStore
                    ?.getUser?.(
                        recipientId
                    )
                : null;

        return (
            user?.globalName ||
            user?.displayName ||
            user?.username ||
            "Direct Message"
        );
    }

    mountWhenReady() {
        if (
            !this.started ||
            !this.currentChannel
        ) {
            return;
        }

        const messageList =
            document.querySelector(
                '[data-list-id="chat-messages"]'
            );

        if (!messageList) {
            this.cancelWaitForChat?.();

            this.cancelWaitForChat =
                BdApi.DOM.onAdded(
                    '[data-list-id="chat-messages"]',
                    () => {
                        this.cancelWaitForChat =
                            null;

                        this.scheduleRefresh();
                    }
                );

            return;
        }

        const root =
            messageList.closest(
                '[class*="chatContent_"]'
            ) ||
            messageList.closest("main");

        if (!root) {
            return;
        }

        if (
            this.currentRoot !== root
        ) {
            this.unmountSurfaceOnly();

            this.currentRoot = root;

            this.cancelRootWatch =
                BdApi.DOM.onRemoved(
                    root,
                    () => {
                        this.cancelRootWatch =
                            null;

                        this.currentRoot =
                            null;

                        this.currentBackground =
                            null;

                        this.currentButton =
                            null;

                        this.scheduleRefresh();
                    }
                );
        }

        this.currentRoot
            .classList
            .add("dmw-root");

        this.ensureButton();
        this.applyWallpaper();
    }

    ensureButton() {
        if (
            !this.currentRoot ||
            !this.currentChannel
        ) {
            return;
        }

        if (
            this.currentButton
                ?.isConnected
        ) {
            this.updateButtonState();

            return;
        }

        this.cancelButtonWatch?.();

        this.cancelButtonWatch =
            null;

        const button =
            document.createElement(
                "button"
            );

        button.className =
            "dmw-button";

        button.type =
            "button";

        button.title =
            "Change DM wallpaper";

        button.setAttribute(
            "aria-label",
            "Change DM wallpaper"
        );

        button.innerHTML = `
            <svg
                width="22"
                height="22"
                viewBox="0 0 24 24"
                aria-hidden="true"
            >
                <path
                    fill="currentColor"
                    d="M4 3a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2H4Zm0 2h16v9.17l-3.59-3.58a2 2 0 0 0-2.82 0L6 18.17l-2-2V5Zm3.5 2A2.5 2.5 0 1 0 7.5 12a2.5 2.5 0 0 0 0-5Z"
                />
            </svg>
        `;

        button.addEventListener(
            "click",
            () => this.openModal()
        );

        const chatContainer =
            this.currentRoot.closest(
                '[class*="chat_"]'
            ) ||
            this.currentRoot
                .parentElement;

        const toolbar =
            chatContainer
                ?.querySelector(
                    '[class*="title_"] [class*="toolbar_"]'
                ) ||
            document.querySelector(
                '[class*="chat_"] [class*="title_"] [class*="toolbar_"]'
            );

        if (toolbar) {
            toolbar.prepend(
                button
            );
        }
        else {
            button.classList.add(
                "dmw-button-floating"
            );

            this.currentRoot.append(
                button
            );
        }

        this.currentButton =
            button;

        this.updateButtonState();

        this.cancelButtonWatch =
            BdApi.DOM.onRemoved(
                button,
                () => {
                    this.cancelButtonWatch =
                        null;

                    if (
                        this.started &&
                        this.currentRoot
                            ?.isConnected
                    ) {
                        this.currentButton =
                            null;

                        this.ensureButton();
                    }
                }
            );
    }

    updateButtonState() {
        if (
            !this.currentButton ||
            !this.currentChannel
        ) {
            return;
        }

        const config =
            this.getConfig(
                this.currentChannel.id
            );

        const active =
            Boolean(
                config.enabled &&
                config.hasImage &&
                this.currentImageUrl
            );

        this.currentButton
            .classList
            .toggle(
                "dmw-button-active",
                active
            );

        this.currentButton.title =
            active
                ? "Edit this DM wallpaper"
                : "Add a wallpaper to this DM";
    }

    async loadCurrentImage() {
        this.revokeCurrentImageUrl();

        if (!this.currentChannel) {
            return;
        }

        const config =
            this.getConfig(
                this.currentChannel.id
            );

        if (!config.hasImage) {
            return;
        }

        try {
            const record =
                await this.getImageRecord(
                    this.currentChannel.id
                );

            if (!record?.blob) {
                config.hasImage =
                    false;

                this.saveConfig(
                    this.currentChannel.id,
                    config
                );

                return;
            }

            this.currentImageUrl =
                URL.createObjectURL(
                    record.blob
                );
        }
        catch (error) {
            console.error(
                `[${this.name}] Could not load wallpaper`,
                error
            );

            BdApi.UI.showToast(
                "Could not load this wallpaper",
                {
                    type: "error"
                }
            );
        }
    }

    applyWallpaper(
        configOverride = null,
        imageUrlOverride = undefined
    ) {
        if (
            !this.currentRoot ||
            !this.currentChannel
        ) {
            return;
        }

        const config =
            configOverride ||
            this.getConfig(
                this.currentChannel.id
            );

        const imageUrl =
            imageUrlOverride === undefined
                ? this.currentImageUrl
                : imageUrlOverride;

        const active =
            Boolean(
                config.enabled &&
                config.hasImage &&
                imageUrl
            );

        this.currentRoot
            .classList
            .add("dmw-root");

        this.currentRoot
            .classList
            .toggle(
                "dmw-glass",
                active &&
                config.glass
            );

        this.currentRoot
            .style
            .setProperty(
                "--dmw-glass-percent",
                `${
                    this.clamp(
                        config.glassStrength,
                        20,
                        100
                    )
                }%`
            );

        let background =
            this.currentRoot
                .querySelector(
                    ":scope > .dmw-background"
                );

        if (!active) {
            background?.remove();

            this.currentBackground =
                null;

            this.updateButtonState();

            return;
        }

        if (!background) {
            background =
                document.createElement(
                    "div"
                );

            background.className =
                "dmw-background";

            background.setAttribute(
                "aria-hidden",
                "true"
            );

            background.innerHTML = `
                <div class="dmw-background-image"></div>
                <div class="dmw-background-overlay"></div>
            `;

            this.currentRoot.prepend(
                background
            );
        }

        this.currentBackground =
            background;

        const image =
            background.querySelector(
                ".dmw-background-image"
            );

        const overlay =
            background.querySelector(
                ".dmw-background-overlay"
            );

        image.style.backgroundImage =
            `url(${
                JSON.stringify(
                    imageUrl
                )
            })`;

        image.style.backgroundSize =
            config.fit;

        image.style.backgroundPosition =
            config.position;

        image.style.opacity =
            String(
                this.clamp(
                    config.opacity,
                    0,
                    100
                ) / 100
            );

        image.style.filter = [
            `blur(${
                this.clamp(
                    config.blur,
                    0,
                    30
                )
            }px)`,

            `brightness(${
                this.clamp(
                    config.brightness,
                    30,
                    180
                ) / 100
            })`,

            `saturate(${
                this.clamp(
                    config.saturation,
                    0,
                    200
                ) / 100
            })`
        ].join(" ");

        overlay.style.backgroundColor =
            this.normaliseHex(
                config.overlayColor
            );

        overlay.style.opacity =
            String(
                this.clamp(
                    config.dim,
                    0,
                    95
                ) / 100
            );

        this.updateButtonState();
    }

    getConfig(channelId) {
        return {
            ...this.defaults,
            ...(
                this.configs[
                    channelId
                ] || {}
            )
        };
    }

    saveConfig(
        channelId,
        config
    ) {
        this.configs[channelId] = {
            ...this.defaults,
            ...config
        };

        BdApi.Data.save(
            this.name,
            "configs",
            this.configs
        );
    }

    deleteConfig(channelId) {
        delete this.configs[
            channelId
        ];

        BdApi.Data.save(
            this.name,
            "configs",
            this.configs
        );
    }

    openModal() {
        if (
            !this.currentChannel ||
            !this.currentRoot
        ) {
            return;
        }

        this.closeModal({
            restore: false
        });

        const channelId =
            this.currentChannel.id;

        const originalConfig =
            this.getConfig(
                channelId
            );

        const originalImageUrl =
            this.currentImageUrl;

        const draft = {
            ...originalConfig
        };

        let pendingBlob =
            null;

        let pendingMeta =
            null;

        let previewUrl =
            originalImageUrl;

        const overlay =
            document.createElement(
                "div"
            );

        overlay.className =
            "dmw-modal-layer";

        overlay.innerHTML = `
            <div
                class="dmw-modal"
                role="dialog"
                aria-modal="true"
                aria-labelledby="dmw-title"
            >
                <header class="dmw-modal-header">
                    <div>
                        <h2 id="dmw-title">
                            DM Wallpaper
                        </h2>

                        <p>
                            ${
                                this.escape(
                                    this.currentChannel
                                        .title
                                )
                            }
                            · stored locally on your device
                        </p>
                    </div>

                    <button
                        class="dmw-icon-button dmw-close"
                        type="button"
                        aria-label="Close"
                    >
                        ×
                    </button>
                </header>

                <div class="dmw-modal-content">
                    <section class="dmw-preview-column">
                        <div class="dmw-preview">
                            <div class="dmw-preview-image"></div>
                            <div class="dmw-preview-overlay"></div>

                            <div class="dmw-preview-interface">
                                <div class="dmw-preview-title">
                                    ${
                                        this.escape(
                                            this.currentChannel
                                                .title
                                        )
                                    }
                                </div>

                                <div class="dmw-preview-messages">
                                    <div class="dmw-preview-message">
                                        Every private conversation can have its own wallpaper.
                                    </div>

                                    <div class="dmw-preview-message dmw-preview-message-self">
                                        Only you can see your selected image.
                                    </div>
                                </div>
                            </div>
                        </div>

                        <button
                            class="dmw-drop-zone"
                            type="button"
                        >
                            <strong>
                                Choose or drop an image
                            </strong>

                            <span>
                                PNG, JPG, WEBP or GIF
                                · up to
                                ${
                                    this.formatBytes(
                                        this.maxFileBytes
                                    )
                                }
                            </span>

                            <small class="dmw-file-information">
                                ${
                                    draft.hasImage
                                        ? this.escape(
                                            draft.imageName ||
                                            "Saved wallpaper"
                                        )
                                        : "No image selected"
                                }
                            </small>
                        </button>

                        <input
                            class="dmw-file-input"
                            type="file"
                            accept="image/png,image/jpeg,image/webp,image/gif"
                            hidden
                        >
                    </section>

                    <section class="dmw-options-column">
                        <div class="dmw-option-card">
                            <h3>
                                DISPLAY
                            </h3>

                            ${
                                this.checkboxControl(
                                    "enabled",
                                    "Enable wallpaper",
                                    draft.enabled
                                )
                            }

                            ${
                                this.checkboxControl(
                                    "glass",
                                    "Glass message box",
                                    draft.glass
                                )
                            }
                        </div>

                        <div class="dmw-option-card">
                            <h3>
                                IMAGE
                            </h3>

                            ${
                                this.selectControl(
                                    "fit",
                                    "Image size",
                                    [
                                        [
                                            "cover",
                                            "Cover"
                                        ],
                                        [
                                            "contain",
                                            "Contain"
                                        ],
                                        [
                                            "auto",
                                            "Original size"
                                        ],
                                        [
                                            "100% 100%",
                                            "Stretch"
                                        ]
                                    ],
                                    draft.fit
                                )
                            }

                            ${
                                this.selectControl(
                                    "position",
                                    "Position",
                                    [
                                        [
                                            "center center",
                                            "Center"
                                        ],
                                        [
                                            "center top",
                                            "Top"
                                        ],
                                        [
                                            "center bottom",
                                            "Bottom"
                                        ],
                                        [
                                            "left center",
                                            "Left"
                                        ],
                                        [
                                            "right center",
                                            "Right"
                                        ],
                                        [
                                            "left top",
                                            "Top left"
                                        ],
                                        [
                                            "right top",
                                            "Top right"
                                        ],
                                        [
                                            "left bottom",
                                            "Bottom left"
                                        ],
                                        [
                                            "right bottom",
                                            "Bottom right"
                                        ]
                                    ],
                                    draft.position
                                )
                            }
                        </div>

                        <div class="dmw-option-card">
                            <h3>
                                APPEARANCE
                            </h3>

                            ${
                                this.rangeControl(
                                    "opacity",
                                    "Image opacity",
                                    0,
                                    100,
                                    draft.opacity,
                                    "%"
                                )
                            }

                            ${
                                this.rangeControl(
                                    "dim",
                                    "Dark overlay",
                                    0,
                                    95,
                                    draft.dim,
                                    "%"
                                )
                            }

                            ${
                                this.rangeControl(
                                    "blur",
                                    "Blur",
                                    0,
                                    30,
                                    draft.blur,
                                    " px"
                                )
                            }

                            ${
                                this.rangeControl(
                                    "brightness",
                                    "Brightness",
                                    30,
                                    180,
                                    draft.brightness,
                                    "%"
                                )
                            }

                            ${
                                this.rangeControl(
                                    "saturation",
                                    "Saturation",
                                    0,
                                    200,
                                    draft.saturation,
                                    "%"
                                )
                            }

                            ${
                                this.rangeControl(
                                    "glassStrength",
                                    "Glass strength",
                                    20,
                                    100,
                                    draft.glassStrength,
                                    "%"
                                )
                            }

                            <label class="dmw-color-control">
                                <span>
                                    Overlay color
                                </span>

                                <input
                                    data-color="overlayColor"
                                    type="color"
                                    value="${
                                        this.normaliseHex(
                                            draft.overlayColor
                                        )
                                    }"
                                >
                            </label>
                        </div>
                    </section>
                </div>

                <footer class="dmw-modal-footer">
                    <button
                        class="dmw-action dmw-action-danger dmw-remove"
                        type="button"
                    >
                        Remove wallpaper
                    </button>

                    <div class="dmw-footer-actions">
                        <button
                            class="dmw-action dmw-cancel"
                            type="button"
                        >
                            Cancel
                        </button>

                        <button
                            class="dmw-action dmw-action-primary dmw-save"
                            type="button"
                        >
                            Save
                        </button>
                    </div>
                </footer>
            </div>
        `;

        const previewImage =
            overlay.querySelector(
                ".dmw-preview-image"
            );

        const previewOverlay =
            overlay.querySelector(
                ".dmw-preview-overlay"
            );

        const dropZone =
            overlay.querySelector(
                ".dmw-drop-zone"
            );

        const fileInput =
            overlay.querySelector(
                ".dmw-file-input"
            );

        const fileInformation =
            overlay.querySelector(
                ".dmw-file-information"
            );

        const saveButton =
            overlay.querySelector(
                ".dmw-save"
            );

        const removeButton =
            overlay.querySelector(
                ".dmw-remove"
            );

        const render = () => {
            previewImage
                .style
                .backgroundImage =
                previewUrl
                    ? `url(${
                        JSON.stringify(
                            previewUrl
                        )
                    })`
                    : "none";

            previewImage
                .style
                .backgroundSize =
                draft.fit;

            previewImage
                .style
                .backgroundPosition =
                draft.position;

            previewImage
                .style
                .opacity =
                String(
                    draft.enabled
                        ? this.clamp(
                            draft.opacity,
                            0,
                            100
                        ) / 100
                        : 0
                );

            previewImage
                .style
                .filter = [
                    `blur(${
                        this.clamp(
                            draft.blur,
                            0,
                            30
                        )
                    }px)`,

                    `brightness(${
                        this.clamp(
                            draft.brightness,
                            30,
                            180
                        ) / 100
                    })`,

                    `saturate(${
                        this.clamp(
                            draft.saturation,
                            0,
                            200
                        ) / 100
                    })`
                ].join(" ");

            previewOverlay
                .style
                .backgroundColor =
                this.normaliseHex(
                    draft.overlayColor
                );

            previewOverlay
                .style
                .opacity =
                String(
                    draft.enabled
                        ? this.clamp(
                            draft.dim,
                            0,
                            95
                        ) / 100
                        : 0.72
                );

            removeButton.disabled =
                !draft.hasImage &&
                !pendingBlob;

            saveButton.disabled =
                !draft.hasImage &&
                !pendingBlob;

            if (
                this.currentChannel?.id ===
                channelId
            ) {
                this.applyWallpaper(
                    draft,
                    previewUrl
                );
            }
        };

        overlay
            .querySelectorAll(
                "[data-range]"
            )
            .forEach(input => {
                input.addEventListener(
                    "input",
                    () => {
                        const key =
                            input.dataset
                                .range;

                        draft[key] =
                            Number(
                                input.value
                            );

                        const value =
                            overlay
                                .querySelector(
                                    `[data-value="${key}"]`
                                );

                        if (value) {
                            value.textContent =
                                `${
                                    input.value
                                }${
                                    input.dataset
                                        .suffix ||
                                    ""
                                }`;
                        }

                        render();
                    }
                );
            });

        overlay
            .querySelectorAll(
                "[data-select]"
            )
            .forEach(select => {
                select.addEventListener(
                    "change",
                    () => {
                        draft[
                            select.dataset
                                .select
                        ] =
                            select.value;

                        render();
                    }
                );
            });

        overlay
            .querySelectorAll(
                "[data-check]"
            )
            .forEach(input => {
                input.addEventListener(
                    "change",
                    () => {
                        draft[
                            input.dataset
                                .check
                        ] =
                            input.checked;

                        render();
                    }
                );
            });

        overlay
            .querySelectorAll(
                "[data-color]"
            )
            .forEach(input => {
                input.addEventListener(
                    "input",
                    () => {
                        draft[
                            input.dataset
                                .color
                        ] =
                            input.value;

                        render();
                    }
                );
            });

        const chooseFile = () =>
            fileInput.click();

        dropZone.addEventListener(
            "click",
            chooseFile
        );

        const loadFile =
            async file => {
                if (!file) {
                    return;
                }

                if (
                    !file.type
                        .startsWith(
                            "image/"
                        )
                ) {
                    BdApi.UI.showToast(
                        "Please choose an image file",
                        {
                            type: "error"
                        }
                    );

                    return;
                }

                if (
                    file.size >
                    this.maxFileBytes
                ) {
                    BdApi.UI.showToast(
                        `The image must be ${
                            this.formatBytes(
                                this.maxFileBytes
                            )
                        } or smaller`,
                        {
                            type: "error"
                        }
                    );

                    return;
                }

                try {
                    saveButton.disabled =
                        true;

                    saveButton.textContent =
                        "Processing…";

                    const result =
                        await this.prepareImage(
                            file
                        );

                    if (
                        this.modalPreviewUrl
                    ) {
                        URL.revokeObjectURL(
                            this.modalPreviewUrl
                        );
                    }

                    pendingBlob =
                        result.blob;

                    pendingMeta =
                        result.meta;

                    this.modalPreviewUrl =
                        URL.createObjectURL(
                            result.blob
                        );

                    previewUrl =
                        this.modalPreviewUrl;

                    draft.enabled =
                        true;

                    draft.hasImage =
                        true;

                    draft.imageName =
                        result.meta.name;

                    draft.imageType =
                        result.meta.type;

                    draft.imageSize =
                        result.meta.size;

                    draft.updatedAt =
                        Date.now();

                    const enabled =
                        overlay
                            .querySelector(
                                '[data-check="enabled"]'
                            );

                    if (enabled) {
                        enabled.checked =
                            true;
                    }

                    fileInformation
                        .textContent =
                        `${
                            result.meta.name
                        } · ${
                            this.formatBytes(
                                result.meta.size
                            )
                        }`;

                    render();

                    BdApi.UI.showToast(
                        "Wallpaper ready to save",
                        {
                            type: "success"
                        }
                    );
                }
                catch (error) {
                    console.error(
                        `[${this.name}] Could not process image`,
                        error
                    );

                    BdApi.UI.showToast(
                        error?.message ||
                        "Could not process this image",
                        {
                            type: "error"
                        }
                    );
                }
                finally {
                    saveButton.textContent =
                        "Save";

                    render();
                }
            };

        fileInput.addEventListener(
            "change",
            () => {
                void loadFile(
                    fileInput
                        .files?.[0]
                );

                fileInput.value =
                    "";
            }
        );

        dropZone.addEventListener(
            "dragover",
            event => {
                event.preventDefault();

                dropZone
                    .classList
                    .add(
                        "dmw-drop-zone-active"
                    );
            }
        );

        dropZone.addEventListener(
            "dragleave",
            () => {
                dropZone
                    .classList
                    .remove(
                        "dmw-drop-zone-active"
                    );
            }
        );

        dropZone.addEventListener(
            "drop",
            event => {
                event.preventDefault();

                dropZone
                    .classList
                    .remove(
                        "dmw-drop-zone-active"
                    );

                void loadFile(
                    event
                        .dataTransfer
                        ?.files?.[0]
                );
            }
        );

        const cancel = () => {
            if (
                this.currentChannel?.id ===
                channelId
            ) {
                this.applyWallpaper(
                    originalConfig,
                    originalImageUrl
                );
            }

            this.closeModal({
                restore: false
            });
        };

        overlay
            .querySelector(
                ".dmw-close"
            )
            .addEventListener(
                "click",
                cancel
            );

        overlay
            .querySelector(
                ".dmw-cancel"
            )
            .addEventListener(
                "click",
                cancel
            );

        overlay.addEventListener(
            "mousedown",
            event => {
                if (
                    event.target ===
                    overlay
                ) {
                    cancel();
                }
            }
        );

        saveButton.addEventListener(
            "click",
            async () => {
                if (
                    !draft.hasImage &&
                    !pendingBlob
                ) {
                    BdApi.UI.showToast(
                        "Choose an image first",
                        {
                            type: "error"
                        }
                    );

                    return;
                }

                try {
                    saveButton.disabled =
                        true;

                    saveButton.textContent =
                        "Saving…";

                    if (pendingBlob) {
                        await this
                            .putImageRecord(
                                channelId,
                                pendingBlob,
                                pendingMeta
                            );
                    }

                    this.saveConfig(
                        channelId,
                        draft
                    );

                    if (
                        this.currentChannel
                            ?.id ===
                        channelId
                    ) {
                        if (
                            pendingBlob &&
                            this.modalPreviewUrl
                        ) {
                            this.revokeCurrentImageUrl();

                            this.currentImageUrl =
                                this.modalPreviewUrl;

                            this.modalPreviewUrl =
                                null;
                        }

                        this.applyWallpaper();
                    }

                    this.closeModal({
                        restore: false
                    });

                    BdApi.UI.showToast(
                        "Wallpaper saved for this DM",
                        {
                            type: "success"
                        }
                    );
                }
                catch (error) {
                    console.error(
                        `[${this.name}] Could not save wallpaper`,
                        error
                    );

                    BdApi.UI.showToast(
                        "Could not save this wallpaper",
                        {
                            type: "error"
                        }
                    );

                    saveButton.disabled =
                        false;

                    saveButton.textContent =
                        "Save";
                }
            }
        );

        removeButton.addEventListener(
            "click",
            () => {
                BdApi.UI
                    .showConfirmationModal(
                        "Remove this wallpaper?",
                        "The stored image and its settings will be deleted from this device.",
                        {
                            danger: true,

                            confirmText:
                                "Remove",

                            cancelText:
                                "Cancel",

                            onConfirm:
                                async () => {
                                    try {
                                        await this
                                            .deleteImageRecord(
                                                channelId
                                            );

                                        this.deleteConfig(
                                            channelId
                                        );

                                        if (
                                            this.currentChannel
                                                ?.id ===
                                            channelId
                                        ) {
                                            this.revokeCurrentImageUrl();

                                            this.currentImageUrl =
                                                null;

                                            this.applyWallpaper(
                                                this.defaults,
                                                null
                                            );
                                        }

                                        this.closeModal({
                                            restore: false
                                        });

                                        BdApi.UI
                                            .showToast(
                                                "Wallpaper removed",
                                                {
                                                    type: "success"
                                                }
                                            );
                                    }
                                    catch (error) {
                                        console.error(
                                            `[${this.name}] Could not remove wallpaper`,
                                            error
                                        );

                                        BdApi.UI
                                            .showToast(
                                                "Could not remove this wallpaper",
                                                {
                                                    type: "error"
                                                }
                                            );
                                    }
                                }
                        }
                    );
            }
        );

        this.modalKeyHandler =
            event => {
                if (
                    event.key ===
                    "Escape"
                ) {
                    cancel();
                }
            };

        this.modalPasteHandler =
            event => {
                const file =
                    [
                        ...(
                            event
                                .clipboardData
                                ?.items ||
                            []
                        )
                    ]
                    .find(item =>
                        item.type
                            .startsWith(
                                "image/"
                            )
                    )
                    ?.getAsFile?.();

                if (file) {
                    event.preventDefault();

                    void loadFile(
                        file
                    );
                }
            };

        document.addEventListener(
            "keydown",
            this.modalKeyHandler
        );

        document.addEventListener(
            "paste",
            this.modalPasteHandler
        );

        document.body.append(
            overlay
        );

        this.modal =
            overlay;

        render();
    }

    closeModal({
        restore = false
    } = {}) {
        if (
            restore &&
            this.currentChannel
        ) {
            this.applyWallpaper();
        }

        if (
            this.modalKeyHandler
        ) {
            document
                .removeEventListener(
                    "keydown",
                    this.modalKeyHandler
                );
        }

        if (
            this.modalPasteHandler
        ) {
            document
                .removeEventListener(
                    "paste",
                    this.modalPasteHandler
                );
        }

        this.modalKeyHandler =
            null;

        this.modalPasteHandler =
            null;

        this.modal?.remove();

        this.modal =
            null;

        if (
            this.modalPreviewUrl
        ) {
            URL.revokeObjectURL(
                this.modalPreviewUrl
            );

            this.modalPreviewUrl =
                null;
        }
    }

    async prepareImage(file) {
        /*
         * GIF files remain untouched
         * to preserve their animation.
         */
        if (
            file.type ===
            "image/gif"
        ) {
            return {
                blob: file,

                meta: {
                    name:
                        file.name ||
                        "wallpaper.gif",

                    type:
                        file.type,

                    size:
                        file.size,

                    originalSize:
                        file.size
                }
            };
        }

        const sourceUrl =
            URL.createObjectURL(
                file
            );

        try {
            const image =
                await new Promise(
                    (
                        resolve,
                        reject
                    ) => {
                        const element =
                            new Image();

                        element.onload =
                            () =>
                                resolve(
                                    element
                                );

                        element.onerror =
                            () =>
                                reject(
                                    new Error(
                                        "The selected image could not be decoded."
                                    )
                                );

                        element.src =
                            sourceUrl;
                    }
                );

            const maxWidth =
                2560;

            const maxHeight =
                1440;

            const scale =
                Math.min(
                    1,

                    maxWidth /
                    image.naturalWidth,

                    maxHeight /
                    image.naturalHeight
                );

            const width =
                Math.max(
                    1,

                    Math.round(
                        image.naturalWidth *
                        scale
                    )
                );

            const height =
                Math.max(
                    1,

                    Math.round(
                        image.naturalHeight *
                        scale
                    )
                );

            const canvas =
                document.createElement(
                    "canvas"
                );

            canvas.width =
                width;

            canvas.height =
                height;

            const context =
                canvas.getContext(
                    "2d",
                    {
                        alpha: true
                    }
                );

            if (!context) {
                throw new Error(
                    "Image processing is unavailable on this Discord installation."
                );
            }

            context.imageSmoothingEnabled =
                true;

            context.imageSmoothingQuality =
                "high";

            context.drawImage(
                image,
                0,
                0,
                width,
                height
            );

            const outputType =
                "image/webp";

            const blob =
                await new Promise(
                    (
                        resolve,
                        reject
                    ) => {
                        canvas.toBlob(
                            result =>
                                result
                                    ? resolve(
                                        result
                                    )
                                    : reject(
                                        new Error(
                                            "The image could not be compressed."
                                        )
                                    ),

                            outputType,
                            0.9
                        );
                    }
                );

            return {
                blob,

                meta: {
                    name:
                        this.replaceExtension(
                            file.name ||
                            "wallpaper",
                            "webp"
                        ),

                    type:
                        outputType,

                    size:
                        blob.size,

                    originalSize:
                        file.size,

                    width,
                    height
                }
            };
        }
        finally {
            URL.revokeObjectURL(
                sourceUrl
            );
        }
    }

    async migrateLegacyWallpaper(
        channelInfo
    ) {
        if (
            !channelInfo
                .isDirectMessage ||
            !channelInfo
                .recipientId
        ) {
            return;
        }

        if (
            this.configs[
                channelInfo.id
            ]?.hasImage
        ) {
            return;
        }

        const legacy =
            this.legacyWallpapers
                ?.[
                    channelInfo
                        .recipientId
                ];

        if (
            !legacy?.image ||
            !String(
                legacy.image
            ).startsWith(
                "data:image/"
            )
        ) {
            return;
        }

        try {
            const response =
                await fetch(
                    legacy.image
                );

            const blob =
                await response.blob();

            await this.putImageRecord(
                channelInfo.id,
                blob,
                {
                    name:
                        "migrated-wallpaper",

                    type:
                        blob.type ||
                        "image/webp",

                    size:
                        blob.size,

                    originalSize:
                        blob.size
                }
            );

            const {
                image: _removedImage,
                ...legacySettings
            } = legacy;

            this.saveConfig(
                channelInfo.id,
                {
                    ...this.defaults,
                    ...legacySettings,

                    hasImage:
                        true,

                    imageName:
                        "Migrated wallpaper",

                    imageType:
                        blob.type ||
                        "image/webp",

                    imageSize:
                        blob.size,

                    updatedAt:
                        Date.now()
                }
            );

            delete this
                .legacyWallpapers[
                    channelInfo
                        .recipientId
                ];

            BdApi.Data.save(
                "ChatWallpaperPerPerson",
                "wallpapers",
                this.legacyWallpapers
            );

            BdApi.UI.showToast(
                "Your previous DM wallpaper was migrated",
                {
                    type: "success"
                }
            );
        }
        catch (error) {
            console.error(
                `[${this.name}] Legacy migration failed`,
                error
            );
        }
    }

    openDatabase() {
        return new Promise(
            (
                resolve,
                reject
            ) => {
                const request =
                    indexedDB.open(
                        this.dbName,
                        this.dbVersion
                    );

                request.onupgradeneeded =
                    () => {
                        const database =
                            request.result;

                        if (
                            !database
                                .objectStoreNames
                                .contains(
                                    this.imageStore
                                )
                        ) {
                            database
                                .createObjectStore(
                                    this.imageStore,
                                    {
                                        keyPath:
                                            "id"
                                    }
                                );
                        }
                    };

                request.onsuccess =
                    () =>
                        resolve(
                            request.result
                        );

                request.onerror =
                    () =>
                        reject(
                            request.error ||
                            new Error(
                                "IndexedDB could not be opened."
                            )
                        );

                request.onblocked =
                    () =>
                        reject(
                            new Error(
                                "Wallpaper storage is blocked by another Discord window."
                            )
                        );
            }
        );
    }

    withImageStore(
        mode,
        operation
    ) {
        if (!this.db) {
            return Promise.reject(
                new Error(
                    "Wallpaper storage is unavailable."
                )
            );
        }

        return new Promise(
            (
                resolve,
                reject
            ) => {
                const transaction =
                    this.db.transaction(
                        this.imageStore,
                        mode
                    );

                const store =
                    transaction
                        .objectStore(
                            this.imageStore
                        );

                let result;

                try {
                    result =
                        operation(
                            store
                        );
                }
                catch (error) {
                    reject(error);

                    return;
                }

                transaction.oncomplete =
                    () =>
                        resolve(
                            result?.result ??
                            result
                        );

                transaction.onerror =
                    () =>
                        reject(
                            transaction.error ||
                            new Error(
                                "Wallpaper storage operation failed."
                            )
                        );

                transaction.onabort =
                    () =>
                        reject(
                            transaction.error ||
                            new Error(
                                "Wallpaper storage operation was cancelled."
                            )
                        );
            }
        );
    }

    getImageRecord(channelId) {
        return new Promise(
            (
                resolve,
                reject
            ) => {
                if (!this.db) {
                    reject(
                        new Error(
                            "Wallpaper storage is unavailable."
                        )
                    );

                    return;
                }

                const transaction =
                    this.db.transaction(
                        this.imageStore,
                        "readonly"
                    );

                const request =
                    transaction
                        .objectStore(
                            this.imageStore
                        )
                        .get(
                            channelId
                        );

                request.onsuccess =
                    () =>
                        resolve(
                            request.result ||
                            null
                        );

                request.onerror =
                    () =>
                        reject(
                            request.error ||
                            new Error(
                                "Wallpaper could not be read."
                            )
                        );
            }
        );
    }

    putImageRecord(
        channelId,
        blob,
        meta = {}
    ) {
        return this.withImageStore(
            "readwrite",
            store =>
                store.put({
                    id:
                        channelId,

                    blob,

                    name:
                        meta.name ||
                        "wallpaper",

                    type:
                        meta.type ||
                        blob.type ||
                        "application/octet-stream",

                    size:
                        blob.size,

                    originalSize:
                        meta.originalSize ||
                        blob.size,

                    width:
                        meta.width ||
                        null,

                    height:
                        meta.height ||
                        null,

                    updatedAt:
                        Date.now()
                })
        );
    }

    deleteImageRecord(channelId) {
        return this.withImageStore(
            "readwrite",
            store =>
                store.delete(
                    channelId
                )
        );
    }

    clearImageRecords() {
        return this.withImageStore(
            "readwrite",
            store =>
                store.clear()
        );
    }

    getAllImageRecords() {
        return new Promise(
            (
                resolve,
                reject
            ) => {
                if (!this.db) {
                    reject(
                        new Error(
                            "Wallpaper storage is unavailable."
                        )
                    );

                    return;
                }

                const transaction =
                    this.db.transaction(
                        this.imageStore,
                        "readonly"
                    );

                const request =
                    transaction
                        .objectStore(
                            this.imageStore
                        )
                        .getAll();

                request.onsuccess =
                    () =>
                        resolve(
                            request.result ||
                            []
                        );

                request.onerror =
                    () =>
                        reject(
                            request.error ||
                            new Error(
                                "Wallpaper storage could not be inspected."
                            )
                        );
            }
        );
    }

    getSettingsPanel() {
        const panel =
            document.createElement(
                "div"
            );

        panel.className =
            "dmw-settings";

        panel.innerHTML = `
            <section class="dmw-settings-card">
                <h2>
                    DM Wallpapers
                </h2>

                <p>
                    Wallpapers are stored locally in IndexedDB.
                    Images are never uploaded by this plugin.
                </p>

                <div class="dmw-settings-stats">
                    <div>
                        <span>
                            Saved wallpapers
                        </span>

                        <strong data-count>
                            …
                        </strong>
                    </div>

                    <div>
                        <span>
                            Storage used
                        </span>

                        <strong data-size>
                            …
                        </strong>
                    </div>
                </div>

                <button
                    class="dmw-action dmw-action-danger"
                    type="button"
                >
                    Delete all wallpapers
                </button>
            </section>
        `;

        const count =
            panel.querySelector(
                "[data-count]"
            );

        const size =
            panel.querySelector(
                "[data-size]"
            );

        const deleteAll =
            panel.querySelector(
                "button"
            );

        const updateStatistics =
            async () => {
                try {
                    const records =
                        await this
                            .getAllImageRecords();

                    count.textContent =
                        String(
                            records.length
                        );

                    size.textContent =
                        this.formatBytes(
                            records.reduce(
                                (
                                    total,
                                    record
                                ) =>
                                    total +
                                    Number(
                                        record.size ||
                                        record.blob
                                            ?.size ||
                                        0
                                    ),

                                0
                            )
                        );
                }
                catch (_) {
                    count.textContent =
                        "Unavailable";

                    size.textContent =
                        "Unavailable";
                }
            };

        deleteAll.addEventListener(
            "click",
            () => {
                BdApi.UI
                    .showConfirmationModal(
                        "Delete all DM wallpapers?",
                        "Every stored wallpaper and all wallpaper settings will be permanently removed from this device.",
                        {
                            danger: true,

                            confirmText:
                                "Delete all",

                            cancelText:
                                "Cancel",

                            onConfirm:
                                async () => {
                                    try {
                                        this.closeModal({
                                            restore: false
                                        });

                                        await this
                                            .clearImageRecords();

                                        this.configs =
                                            {};

                                        BdApi.Data.save(
                                            this.name,
                                            "configs",
                                            {}
                                        );

                                        this.revokeCurrentImageUrl();

                                        this.currentImageUrl =
                                            null;

                                        this.applyWallpaper(
                                            this.defaults,
                                            null
                                        );

                                        await updateStatistics();

                                        BdApi.UI
                                            .showToast(
                                                "All DM wallpapers were deleted",
                                                {
                                                    type: "success"
                                                }
                                            );
                                    }
                                    catch (error) {
                                        console.error(
                                            `[${this.name}] Could not clear storage`,
                                            error
                                        );

                                        BdApi.UI
                                            .showToast(
                                                "Could not delete all wallpapers",
                                                {
                                                    type: "error"
                                                }
                                            );
                                    }
                                }
                        }
                    );
            }
        );

        void updateStatistics();

        return panel;
    }

    unmountCurrent({
        revokeImage = false
    } = {}) {
        this.cancelPendingWatchers();

        this.unmountSurfaceOnly();

        if (revokeImage) {
            this.revokeCurrentImageUrl();
        }
    }

    unmountSurfaceOnly() {
        this.cancelRootWatch?.();
        this.cancelButtonWatch?.();

        this.cancelRootWatch =
            null;

        this.cancelButtonWatch =
            null;

        this.currentButton?.remove();

        this.currentButton =
            null;

        this.currentBackground?.remove();

        this.currentBackground =
            null;

        if (this.currentRoot) {
            this.currentRoot
                .classList
                .remove(
                    "dmw-root",
                    "dmw-glass"
                );

            this.currentRoot
                .style
                .removeProperty(
                    "--dmw-glass-percent"
                );

            this.currentRoot
                .querySelector(
                    ":scope > .dmw-background"
                )
                ?.remove();
        }

        this.currentRoot =
            null;
    }

    cancelPendingWatchers() {
        this.cancelWaitForChat?.();

        this.cancelWaitForChat =
            null;
    }

    revokeCurrentImageUrl() {
        if (
            this.currentImageUrl
        ) {
            URL.revokeObjectURL(
                this.currentImageUrl
            );

            this.currentImageUrl =
                null;
        }
    }

    checkboxControl(
        key,
        label,
        checked
    ) {
        return `
            <label class="dmw-checkbox-control">
                <span>
                    ${this.escape(label)}
                </span>

                <input
                    data-check="${this.escape(key)}"
                    type="checkbox"
                    ${
                        checked
                            ? "checked"
                            : ""
                    }
                >
            </label>
        `;
    }

    rangeControl(
        key,
        label,
        min,
        max,
        value,
        suffix
    ) {
        return `
            <label class="dmw-range-control">
                <span>
                    <b>
                        ${this.escape(label)}
                    </b>

                    <i data-value="${this.escape(key)}">
                        ${Number(value)}${this.escape(suffix)}
                    </i>
                </span>

                <input
                    data-range="${this.escape(key)}"
                    data-suffix="${this.escape(suffix)}"
                    type="range"
                    min="${Number(min)}"
                    max="${Number(max)}"
                    value="${Number(value)}"
                >
            </label>
        `;
    }

    selectControl(
        key,
        label,
        options,
        selected
    ) {
        const items =
            options
                .map(([
                    value,
                    text
                ]) => `
                    <option
                        value="${this.escape(value)}"
                        ${
                            value === selected
                                ? "selected"
                                : ""
                        }
                    >
                        ${this.escape(text)}
                    </option>
                `)
                .join("");

        return `
            <label class="dmw-select-control">
                <span>
                    ${this.escape(label)}
                </span>

                <select
                    data-select="${this.escape(key)}"
                >
                    ${items}
                </select>
            </label>
        `;
    }

    replaceExtension(
        name,
        extension
    ) {
        const clean =
            String(
                name ||
                "wallpaper"
            )
            .replace(
                /\.[^/.]+$/,
                ""
            );

        return `${clean}.${extension}`;
    }

    normaliseHex(value) {
        const text =
            String(
                value ||
                ""
            )
            .trim();

        return /^#[0-9a-f]{6}$/i
            .test(text)
                ? text
                : "#000000";
    }

    clamp(
        value,
        min,
        max
    ) {
        const number =
            Number(value);

        return Math.min(
            max,
            Math.max(
                min,
                Number.isFinite(
                    number
                )
                    ? number
                    : min
            )
        );
    }

    formatBytes(bytes) {
        const value =
            Number(bytes) ||
            0;

        if (
            value < 1024
        ) {
            return `${value} B`;
        }

        if (
            value <
            1024 * 1024
        ) {
            return `${
                (
                    value /
                    1024
                ).toFixed(1)
            } KB`;
        }

        return `${
            (
                value /
                1024 /
                1024
            ).toFixed(1)
        } MB`;
    }

    escape(value) {
        return String(
            value ??
            ""
        )
        .replaceAll(
            "&",
            "&amp;"
        )
        .replaceAll(
            "<",
            "&lt;"
        )
        .replaceAll(
            ">",
            "&gt;"
        )
        .replaceAll(
            '"',
            "&quot;"
        )
        .replaceAll(
            "'",
            "&#039;"
        );
    }

    css() {
        return `
            .dmw-root {
                position: relative !important;
                isolation: isolate !important;
                overflow: hidden !important;
                background: transparent !important;
            }

            .dmw-background {
                position: absolute;
                inset: 0;
                z-index: 0;

                overflow: hidden;
                pointer-events: none;

                background: #000;
            }

            .dmw-background-image,
            .dmw-background-overlay {
                position: absolute;
                inset: -32px;
            }

            .dmw-background-image {
                background-repeat: no-repeat;
                background-position: center;
                background-size: cover;

                transition:
                    opacity .16s ease,
                    filter .16s ease;
            }

            .dmw-background-overlay {
                inset: 0;

                transition:
                    opacity .16s ease,
                    background-color .16s ease;
            }

            .dmw-root > :not(.dmw-background) {
                position: relative;
                z-index: 1;
            }

            .dmw-root [class*="messagesWrapper_"],
            .dmw-root [class*="scroller_"],
            .dmw-root [class*="scrollerContent_"],
            .dmw-root [data-list-id="chat-messages"],
            .dmw-root [data-list-id="chat-messages"] > div {
                background: transparent !important;
            }

            .dmw-root.dmw-glass [class*="channelTextArea_"],
            .dmw-root.dmw-glass [class*="scrollableContainer_"] {
                background:
                    color-mix(
                        in srgb,
                        var(--background-secondary)
                        var(--dmw-glass-percent, 78%),
                        transparent
                    ) !important;

                backdrop-filter:
                    blur(16px)
                    saturate(125%);

                -webkit-backdrop-filter:
                    blur(16px)
                    saturate(125%);
            }

            .dmw-button {
                position: relative;

                width: 32px;
                height: 32px;
                min-width: 32px;

                display: inline-flex;
                align-items: center;
                justify-content: center;

                margin: 0 2px;
                padding: 0;

                border: 0;
                border-radius: 8px;

                color:
                    var(
                        --interactive-normal
                    );

                background:
                    transparent;

                cursor: pointer;

                transition:
                    background .14s ease,
                    color .14s ease,
                    transform .14s ease;
            }

            .dmw-button:hover {
                color:
                    var(
                        --interactive-hover
                    );

                background:
                    var(
                        --background-modifier-hover
                    );

                transform:
                    translateY(-1px);
            }

            .dmw-button-active {
                color:
                    var(
                        --brand-500,
                        #5865f2
                    );
            }

            .dmw-button-active::after {
                content: "";

                position: absolute;
                right: 3px;
                bottom: 3px;

                width: 6px;
                height: 6px;

                border-radius: 50%;

                background:
                    var(
                        --status-positive,
                        #23a55a
                    );

                box-shadow:
                    0 0 0 2px
                    var(
                        --background-primary
                    );
            }

            .dmw-button-floating {
                position: absolute !important;
                right: 18px;
                bottom: 88px;
                z-index: 30 !important;

                width: 42px;
                height: 42px;

                border-radius: 14px;

                color:
                    var(
                        --interactive-normal
                    );

                background:
                    var(
                        --background-floating
                    ) !important;

                box-shadow:
                    0 12px 35px
                    rgba(
                        0,
                        0,
                        0,
                        .38
                    );
            }

            .dmw-modal-layer {
                position: fixed;
                inset: 0;
                z-index: 100000;

                display: flex;
                align-items: center;
                justify-content: center;

                padding: 24px;

                background:
                    rgba(
                        0,
                        0,
                        0,
                        .72
                    );

                backdrop-filter:
                    blur(7px);

                -webkit-backdrop-filter:
                    blur(7px);
            }

            .dmw-modal {
                width:
                    min(
                        920px,
                        calc(
                            100vw -
                            48px
                        )
                    );

                max-height:
                    calc(
                        100vh -
                        48px
                    );

                display: flex;
                flex-direction: column;

                overflow: hidden;

                border:
                    1px solid
                    var(
                        --background-modifier-accent
                    );

                border-radius: 20px;

                color:
                    var(
                        --text-normal
                    );

                background:
                    var(
                        --modal-background,
                        var(
                            --background-primary
                        )
                    );

                box-shadow:
                    0 32px 100px
                    rgba(
                        0,
                        0,
                        0,
                        .62
                    );
            }

            .dmw-modal-header,
            .dmw-modal-footer {
                display: flex;
                align-items: center;
                justify-content: space-between;

                gap: 14px;
                padding: 17px 20px;
            }

            .dmw-modal-header {
                border-bottom:
                    1px solid
                    var(
                        --background-modifier-accent
                    );
            }

            .dmw-modal-header h2 {
                margin: 0;

                color:
                    var(
                        --header-primary
                    );

                font-size: 20px;
                font-weight: 800;
            }

            .dmw-modal-header p {
                margin: 4px 0 0;

                color:
                    var(
                        --text-muted
                    );

                font-size: 13px;
            }

            .dmw-icon-button {
                width: 36px;
                height: 36px;

                padding: 0;

                border: 0;
                border-radius: 10px;

                color:
                    var(
                        --interactive-normal
                    );

                background:
                    transparent;

                cursor: pointer;

                font-size: 23px;
            }

            .dmw-icon-button:hover {
                color:
                    var(
                        --interactive-hover
                    );

                background:
                    var(
                        --background-modifier-hover
                    );
            }

            .dmw-modal-content {
                display: grid;

                grid-template-columns:
                    minmax(
                        0,
                        1.06fr
                    )
                    minmax(
                        310px,
                        .94fr
                    );

                gap: 18px;

                min-height: 0;

                padding: 20px;

                overflow: auto;
            }

            .dmw-preview-column,
            .dmw-options-column {
                min-width: 0;
            }

            .dmw-preview {
                position: sticky;
                top: 0;

                height: 420px;

                overflow: hidden;

                border:
                    1px solid
                    var(
                        --background-modifier-accent
                    );

                border-radius: 17px;

                background:
                    var(
                        --background-secondary
                    );
            }

            .dmw-preview-image,
            .dmw-preview-overlay {
                position: absolute;
                inset: -24px;
            }

            .dmw-preview-image {
                background-repeat:
                    no-repeat;

                background-position:
                    center;

                background-size:
                    cover;
            }

            .dmw-preview-overlay {
                inset: 0;
            }

            .dmw-preview-interface {
                position: absolute;
                inset: 0;

                display: flex;
                flex-direction: column;
                justify-content: space-between;

                pointer-events: none;
            }

            .dmw-preview-title {
                padding: 17px;

                color: #fff;

                font-weight: 800;

                text-shadow:
                    0 2px 12px
                    rgba(
                        0,
                        0,
                        0,
                        .75
                    );

                background:
                    linear-gradient(
                        rgba(
                            0,
                            0,
                            0,
                            .66
                        ),
                        transparent
                    );
            }

            .dmw-preview-messages {
                display: grid;

                gap: 10px;
                padding: 17px;
            }

            .dmw-preview-message {
                width: 76%;

                padding: 10px 12px;

                border-radius: 12px;

                color: #fff;

                background:
                    rgba(
                        20,
                        22,
                        28,
                        .72
                    );

                backdrop-filter:
                    blur(10px);

                -webkit-backdrop-filter:
                    blur(10px);
            }

            .dmw-preview-message-self {
                justify-self: end;

                background:
                    rgba(
                        88,
                        101,
                        242,
                        .78
                    );
            }

            .dmw-drop-zone {
                width: 100%;

                display: flex;
                flex-direction: column;

                gap: 5px;

                margin-top: 12px;
                padding: 15px;

                border:
                    1px dashed
                    var(
                        --background-modifier-accent
                    );

                border-radius: 13px;

                color:
                    var(
                        --text-muted
                    );

                background:
                    transparent;

                cursor: pointer;
                text-align: center;

                transition:
                    border-color .14s ease,
                    background .14s ease,
                    color .14s ease;
            }

            .dmw-drop-zone:hover,
            .dmw-drop-zone-active {
                color:
                    var(
                        --text-normal
                    );

                border-color:
                    var(
                        --brand-500,
                        #5865f2
                    );

                background:
                    rgba(
                        88,
                        101,
                        242,
                        .1
                    );
            }

            .dmw-drop-zone strong {
                color:
                    var(
                        --header-primary
                    );
            }

            .dmw-drop-zone span,
            .dmw-drop-zone small {
                font-size: 12px;
            }

            .dmw-option-card {
                margin-bottom: 14px;
                padding: 14px;

                border:
                    1px solid
                    var(
                        --background-modifier-accent
                    );

                border-radius: 15px;

                background:
                    var(
                        --background-secondary
                    );
            }

            .dmw-option-card h3 {
                margin: 0 0 12px;

                color:
                    var(
                        --header-secondary
                    );

                font-size: 11px;
                font-weight: 900;
                letter-spacing: .7px;
            }

            .dmw-checkbox-control,
            .dmw-select-control,
            .dmw-color-control {
                min-height: 40px;

                display: flex;
                align-items: center;
                justify-content: space-between;

                gap: 14px;

                color:
                    var(
                        --text-normal
                    );

                font-size: 13px;
            }

            .dmw-checkbox-control +
            .dmw-checkbox-control {
                border-top:
                    1px solid
                    var(
                        --background-modifier-accent
                    );
            }

            .dmw-checkbox-control input {
                width: 18px;
                height: 18px;

                accent-color:
                    var(
                        --brand-500,
                        #5865f2
                    );
            }

            .dmw-select-control {
                align-items: stretch;
                flex-direction: column;

                gap: 7px;

                margin-bottom: 12px;
            }

            .dmw-select-control:last-child {
                margin-bottom: 0;
            }

            .dmw-select-control select {
                width: 100%;

                padding: 9px 10px;

                border:
                    1px solid
                    var(
                        --background-modifier-accent
                    );

                border-radius: 9px;

                color:
                    var(
                        --text-normal
                    );

                background:
                    var(
                        --input-background,
                        var(
                            --background-tertiary
                        )
                    );
            }

            .dmw-range-control {
                display: block;

                margin-bottom: 13px;
            }

            .dmw-range-control > span {
                display: flex;
                align-items: center;
                justify-content: space-between;

                gap: 12px;

                margin-bottom: 7px;

                font-size: 13px;
            }

            .dmw-range-control b {
                font-weight: 500;
            }

            .dmw-range-control i {
                color:
                    var(
                        --text-muted
                    );

                font-style: normal;
            }

            .dmw-range-control input {
                width: 100%;

                accent-color:
                    var(
                        --brand-500,
                        #5865f2
                    );
            }

            .dmw-color-control input {
                width: 44px;
                height: 30px;

                padding: 2px;

                border:
                    1px solid
                    var(
                        --background-modifier-accent
                    );

                border-radius: 8px;

                background:
                    transparent;

                cursor: pointer;
            }

            .dmw-modal-footer {
                border-top:
                    1px solid
                    var(
                        --background-modifier-accent
                    );
            }

            .dmw-footer-actions {
                display: flex;
                gap: 9px;
            }

            .dmw-action {
                min-height: 38px;

                padding: 0 15px;

                border: 0;
                border-radius: 9px;

                color:
                    var(
                        --text-normal
                    );

                background:
                    var(
                        --button-secondary-background,
                        var(
                            --background-modifier-selected
                        )
                    );

                font-weight: 700;
                cursor: pointer;
            }

            .dmw-action:hover:not(:disabled) {
                filter:
                    brightness(1.08);
            }

            .dmw-action-primary {
                color: #fff;

                background:
                    var(
                        --brand-500,
                        #5865f2
                    );
            }

            .dmw-action-danger {
                color: #fff;

                background:
                    var(
                        --status-danger,
                        #da373c
                    );
            }

            .dmw-action:disabled {
                opacity: .45;
                cursor: not-allowed;
            }

            .dmw-settings {
                padding: 16px;

                color:
                    var(
                        --text-normal
                    );
            }

            .dmw-settings-card {
                padding: 18px;

                border:
                    1px solid
                    var(
                        --background-modifier-accent
                    );

                border-radius: 15px;

                background:
                    var(
                        --background-secondary
                    );
            }

            .dmw-settings-card h2 {
                margin: 0 0 7px;

                color:
                    var(
                        --header-primary
                    );
            }

            .dmw-settings-card p {
                margin: 0 0 18px;

                color:
                    var(
                        --text-muted
                    );
            }

            .dmw-settings-stats {
                display: grid;

                grid-template-columns:
                    repeat(
                        2,
                        minmax(
                            0,
                            1fr
                        )
                    );

                gap: 10px;

                margin-bottom: 17px;
            }

            .dmw-settings-stats > div {
                display: flex;
                flex-direction: column;

                gap: 5px;
                padding: 13px;

                border-radius: 11px;

                background:
                    var(
                        --background-primary
                    );
            }

            .dmw-settings-stats span {
                color:
                    var(
                        --text-muted
                    );

                font-size: 12px;
            }

            .dmw-settings-stats strong {
                color:
                    var(
                        --header-primary
                    );

                font-size: 18px;
            }

            @media (
                max-width: 780px
            ) {
                .dmw-modal-content {
                    grid-template-columns:
                        1fr;
                }

                .dmw-preview {
                    position: relative;

                    height: 330px;
                }

                .dmw-modal-footer {
                    align-items: stretch;
                    flex-direction: column;
                }

                .dmw-footer-actions {
                    width: 100%;
                }

                .dmw-footer-actions
                .dmw-action {
                    flex: 1;
                }
            }
        `;
    }
};