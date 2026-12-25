<template>
  <div
    class="cc-wrap"
    :class="[themeClass, { 'cc-first-query-lock': firstAwaitingAssistant, 'is-focus-split': focusSplitNarrow, 'is-single-pane': singlePaneWide, 'is-split-drawer-open': focusSplitNarrow && splitSidebarDrawerOpen }]"
    @dragover.prevent
    @drop.prevent="onDrop"
  >
    <ProjectTabs
      v-if="!embedded"
      :projects="projectTabSummaries"
      :activeProjectId="activeProjectId"
      @switchProject="switchProject"
      @deleteProject="requestDeleteProject"
      @newProject="newProject"
      @closeAll="closeAllProjects"
      @reorderProjects="reorderProjects"
    />

    <PanelTopBar
      v-if="profile.capabilities.topBar"
      :cwd="activeProject?.cwd || ''"
      :locked="Boolean(activeProject?.cwdLocked)"
      @select-dir="selectDir(activeProject)"
      @open-dir="openCwd"
    />

    <div class="cc-content">
      <HistorySidebar
        :sessions="activeProject?.chats || []"
        :activeId="activeChatId"
        v-model:sidebarOpen="sidebarOpen"
        :running-count="activeProjectRunningCount"
        :newChatDisabled="!activeProject?.cwdLocked"
        :loading="sidebarLoading"
        :refreshing="sidebarRefreshing || initialScanProjectId === activeProjectId"
        :project-cwd="activeProject?.cwd || ''"
        :show-project-settings="Boolean(profile.projectSettings)"
        :project-additional-dirs="activeProject?.additionalDirectories || []"
        :format-title="profile.history?.formatTitle || null"
        :agent-key="profile.agentKey"
        :session-hierarchy="activeSessionHierarchy"
        :hierarchy-model="sessionHierarchyModel"
        @update:sessionHierarchy="updateActiveSessionHierarchy"
        @switchTab="switchChat"
        @requestDelete="requestDeleteChat"
        @openSettings="openSettings"
        @newChat="newChat"
        @refresh="refreshSessions({ force: true })"
        @rename="handleRenameChat"
        @addDirectory="addProjectDirectory"
        @removeDirectory="removeProjectDirectory"
      />

      <div class="cc-main" @pointerdown="closeSplitSidebarDrawer">
        <div v-if="initializing" class="cc-init-overlay">
          <div class="cc-init-card">
            <div class="cc-init-spinner"></div>
            <div class="cc-init-title">{{ $t('agent.restoringSession') }}</div>
            <div class="cc-init-sub">{{ $t('agent.restoringSessionHint') }}</div>
          </div>
        </div>
        <!-- embedded（共享设置）下设置页实例由 SharedSettings 挂载；面板自己不再常驻一个
             永不显示的实例——两个实例都订阅登录状态，登录成功会被处理两遍
             （2 条「登录成功」toast + 当前会话里 2 条「已切换 API」系统消息，上线前审查 P3-1） -->
        <component :is="settingsComponent" v-if="!embedded" ref="apiSettingRef" @providerActivated="handleProviderActivated" />

        <!-- 顶部信息坞（单 tab 退化形态）：任务条 + 后台任务 + 会话监控面板 -->
        <TopDock
          v-if="profile.capabilities.orchestration || profile.taskSurface || backgroundTasks.length > 0"
          :tabs="dockTabs"
          v-model:active-key="dockActiveKey"
          v-model:collapsed="orchDockCollapsed"
        >
          <template #actions>
            <button
              v-if="taskTabActive"
              type="button"
              class="top-dock-action"
              @click="dismissTaskSurface"
            >{{ $t('common.close') }}</button>
            <button
              v-else-if="orchTabActive"
              type="button"
              class="top-dock-action"
              @click="refreshOrchPanel"
            >{{ $t('agent.orchPanelRefresh') }}</button>
          </template>
          <template v-if="taskTabActive">
            <slot name="task-surface" :tab="activeTab" :view="taskSurfaceView">
              <TaskPanel
                bare
                :view="taskSurfaceView"
                @jump-to-message="jumpToMessage"
              />
            </slot>
          </template>
          <BackgroundTasksPanel
            v-else-if="backgroundTabActive"
            :items="backgroundTasks"
            @jump-to-message="jumpToBackgroundTaskMessage"
          />
          <OrchestratorPanel
            v-else-if="orchTabActive"
            ref="orchPanelRef"
            :cwd="activeProject?.cwd || ''"
            :active-chat-key="activeTab?.sessionId || ''"
            :chats="activeProject?.chats || []"
            :panel-active="isPanelActive"
            :expanded="topDockExpanded"
            @count="onOrchestratorPanelCount"
            @running-count="n => orchRunningCount = n"
            @jump="onOrchestratorPanelJump"
          />
        </TopDock>

        <div class="cc-messages-wrap">
        <div class="cc-messages-area">
          <div
            v-if="activeTab"
            :key="activeTab.id"
            class="cc-messages cc-messages-body"
            :ref="setActiveMsgRef"
            @scroll.passive="onMessagesScroll"
            @wheel.passive="onMessagesWheel"
          >
            <MessageList
              ref="messageListRef"
              :tab="activeTab"
              :project-cwd="activeProject?.cwd || ''"
              :currentPlanOverview="currentPlanOverview"
              :firstAwaitingAssistant="firstAwaitingAssistant"
              :message-item-component="resolvedMessageItemComponent"
              :empty-icon-class="profile.iconClass"
              :empty-title="profile.title"
              :thinking-avatar-class="profile.iconClass"
              :assistant-avatar-class="profile.iconClass"
              :setHistoryTopSentinelRef="NOOP"
              :toolIcon="toolIcon"
              :toolLabel="toolLabel"
              :isWriteTool="isWriteTool"
              :isEditTool="isEditTool"
              :isBashTool="isBashTool"
              :isReadTool="isReadTool"
              @openImage="openImageLightbox"
              @jumpToMessage="jumpToMessage"
              @dismissPlanOverview="dismissPlanOverview"
              @respondPermission="respondPermission"
              @sideAsk="onSideAskFromSelection"
            />
          </div>
          <ScrollToPrevMsg :show="showScrollPrevBtn" @scroll-prev="handleScrollPrev" />
          <ScrollToBottom :show="showScrollBottomBtn" :newMsgCount="newMsgCount" @scroll="handleScrollBottom" />

          <div v-if="activeTab && isActiveTabHistoryDeferred" class="cc-messages cc-messages-placeholder">
            <div class="cc-messages-placeholder-inner">
              <div class="cc-ph-icon" :class="profile.iconClass"></div>
              <div class="cc-ph-title">{{ $t('agent.safeMode') }}</div>
              <p class="cc-ph-sub">{{ $t('agent.safeModeHint') }}</p>
              <p v-if="deferredHistoryHint" class="cc-ph-sub cc-ph-sub-quiet">{{ deferredHistoryHint }}</p>
              <div class="cc-ph-actions">
                <button
                  class="cc-browse-btn"
                  type="button"
                  @click="loadDeferredHistory(activeTab)"
                >{{ $t('agent.loadHistory') }}</button>
                <button
                  class="cc-secondary-btn"
                  type="button"
                  @click="newChat"
                >{{ $t('chat.newChat') }}</button>
              </div>
            </div>
          </div>

          <div v-if="!activeTab" class="cc-messages cc-messages-placeholder">
            <div class="cc-messages-placeholder-inner">
              <div class="cc-ph-icon" :class="profile.iconClass"></div>
              <div class="cc-ph-title">{{ profile.title }}</div>
              <p v-if="!activeProject?.cwdLocked" class="cc-ph-sub">{{ $t('agent.selectFirst') }}</p>
              <p v-else class="cc-ph-sub">{{ $t('agent.selectOrNew') }}</p>
              <button
                v-if="!activeProject?.cwdLocked"
                class="cc-browse-btn"
                type="button"
                @click="selectDir(activeProject)"
              >
                <svg width="22" height="22" viewBox="0 0 16 16" fill="currentColor">
                  <path d="M1 3.5A1.5 1.5 0 012.5 2h2.764c.958 0 1.76.56 2.311 1.184C7.985 3.648 8.48 4 9 4h4.5A1.5 1.5 0 0115 5.5v7a1.5 1.5 0 01-1.5 1.5h-11A1.5 1.5 0 011 12.5v-9z"/>
                </svg>
                {{ $t('agent.selectFolder') }}
              </button>
            </div>
          </div>
        </div>
        </div>

        <!-- 四家共用的 32px 非阻塞待处理交互定位条：不接管焦点，只帮助定位卡片。 -->
        <div v-if="pendingShellInteraction" class="cc-pending-locator" role="status" data-testid="pending-interaction-locator">
          <span class="cc-pending-dot" aria-hidden="true"></span>
          <span class="cc-pending-text">{{ pendingShellInteractionText }}</span>
          <button type="button" class="cc-pending-jump" data-testid="pending-interaction-jump" @click="locatePendingShellInteraction">
            {{ $t('agent.inlineLocateCard') }}
          </button>
        </div>
        <slot name="above-dock" />

        <!-- 输入 dock 锚点（T4）：host 可信 chrome 经 Teleport 落入此元素 -->
        <div class="cc-dock-anchor" :id="dockAnchorId"></div>

        <div class="cc-dock-input-wrap" v-show="dockMode !== 'terminal'">
        <div class="cc-input-area" v-show="dockMode === 'chat'">
          <div class="cc-composer-inner">
          <!-- `/` 命令提示：本地命令 + CLI 报告的命令 -->
          <ComposerSlashPopup
            v-if="slashSuggestions.length"
            :suggestions="slashSuggestions"
            :activeIdx="slashIdx"
            :loading="slashLoading"
            @apply="applySlash"
          />
          <!-- `@` 文件提示：项目目录里的相对路径 -->
          <ComposerMentionPopup
            v-if="mentionSuggestions.length"
            :suggestions="mentionSuggestions"
            :activeIdx="mentionIdx"
            :flatMode="mentionFlatMode"
            @apply="applyMention"
            @toggleFlatMode="toggleMentionFlatMode"
          />
          <div class="input-box">
            <ImageAttachmentBar
              v-if="profile.capabilities.images"
              :images="pendingImages"
              @preview="openImageLightbox"
              @remove="(idx) => removeAt(idx)"
            />
            <div class="input-editor-row">
              <textarea
                ref="inputEl"
                class="cc-textarea"
                :placeholder="!activeProject?.cwdLocked ? $t('agent.selectFolderFirst') : (!activeTab ? $t('agent.selectOrNewChat') : (runtime.isTurnLocked(activeTab) ? $t('agent.queueMsg') : $t(appPrefs.sendShortcut === 'ctrlEnter' ? 'agent.sendPlaceholderWithCtrlEnter' : 'agent.sendPlaceholderWithEnter', { name: profile.placeholderName || profile.title })))"
                :disabled="!activeProject?.cwdLocked || !activeTab || isActiveTabHistoryDeferred"
                @keydown="onKeydown"
                @input="onComposerInput"
                @compositionstart="onCompositionStart"
                @compositionend="onComposerCompositionEnd"
                @blur="persistActiveInputDraftAsync"
                @paste="onPaste($event)"
                rows="1"
              ></textarea>
              <div class="input-actions">
                <VoiceMicButton
                  :dictation="voiceDictation"
                  :disabled="!activeProject?.cwdLocked || !activeTab || isActiveTabHistoryDeferred"
                />
                <button v-if="activeTab?.thinking" type="button" class="abort-btn" @click="abortSession" :title="$t('agent.abortShort')">
                  <svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor"><path d="M5 3.5h6A1.5 1.5 0 0112.5 5v6a1.5 1.5 0 01-1.5 1.5H5A1.5 1.5 0 013.5 11V5A1.5 1.5 0 015 3.5z"/></svg>
                </button>
                <button class="send-btn" :disabled="!canSend" :title="runtime.isTurnLocked(activeTab) ? $t('agent.queueSend') : $t('chat.sendShort')" @click="sendMessage">
                  <svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor"><path d="M15.964.686a.5.5 0 00-.65-.65L.767 5.855H.766l-.452.18a.5.5 0 00-.082.887l.41.26.001.002 4.995 3.178 3.178 4.995.002.002.26.41a.5.5 0 00.886-.083l6-15Zm-1.833 1.89L6.637 10.07l-.215-.338a.5.5 0 00-.154-.154l-.338-.215 7.494-7.494 1.178-.471-.47 1.178z"/></svg>
                </button>
              </div>
            </div>
          </div>
          <!-- 工具栏与 Claude Code / Codex 输入区同一语言：左侧操作按钮，右侧紧凑下拉。
             图片 / 模型 / run mode / effort 均由 profile 声明；无选项时保留控件并说明原因，
             不用静态兜底值冒充可用模型。 -->
          <div class="cli-toolbar">
            <div class="toolbar-left">
              <!-- 与 Claude Code / Codex 同一个入口：同一个图标、同一句提示（选择、拖入、粘贴都可以）。 -->
              <button v-if="profile.capabilities.images" type="button" class="toolbar-btn" data-testid="composer-attach" :disabled="!activeProject?.cwdLocked || !activeTab" :title="$t('agent.selectFile')" @click="addImageClick">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M21.44 11.05l-9.19 9.19a6 6 0 01-8.49-8.49l9.19-9.19a4 4 0 015.66 5.66l-9.2 9.19a2 2 0 01-2.83-2.83l8.49-8.48"/>
                </svg>
              </button>
              <!-- `@` 引用项目文件、`/` 选命令（本地命令 + CLI 报告的命令）。`/` 在输入可用时始终渲染；
                   未配置 / 账号未登录时禁用（ui-contract §3.3 / 对称契约 §2.6）。 -->
              <button type="button" class="toolbar-btn" data-testid="composer-mention" :disabled="!composerAssistEnabled" :title="$t('agent.refFile')" @click="triggerMention">
                <span class="toolbar-char">@</span>
              </button>
              <button type="button" class="toolbar-btn" data-testid="composer-slash" :disabled="!composerAssistEnabled || !inputUsableForSlash" :title="$t('agent.command')" @click="triggerSlash">
                <span class="toolbar-char">/</span>
              </button>
              <ComposerPlusMenu
                v-if="plusMenuEntries.length"
                :disabled="!composerAssistEnabled"
                :entries="plusMenuEntries"
                @action="onPlusMenuAction"
                @toggle="onPlusMenuToggle"
              />
            </div>
            <div class="toolbar-right">
              <div v-if="hasQuotaSupport" class="toolbar-quota-wrap">
                <button
                  type="button"
                  class="mode-select quota-btn"
                  data-testid="composer-quota"
                  :title="$t('agent.quotaTitle')"
                  :aria-label="$t('agent.quotaTitle')"
                  :aria-expanded="quotaPopoverVisible ? 'true' : 'false'"
                  :disabled="!activeTab"
                  @click.stop="toggleQuotaPopover"
                  :class="{ open: quotaPopoverVisible }"
                >
                  <svg class="toolbar-pill-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <rect x="3" y="5" width="18" height="14" rx="2.5"/>
                    <path d="M3 9.5h18"/>
                    <path d="M15.5 14h2.5"/>
                  </svg>
                  <span class="toolbar-pill-label">{{ $t('agent.quotaShort') }}</span>
                </button>
                <ComposerQuotaPopover
                  :visible="quotaPopoverVisible"
                  :loading="quotaLoading"
                  :snapshot="quotaSnapshot"
                  @update:visible="quotaPopoverVisible = $event"
                  @refresh="refreshQuota({ force: true })"
                  @open-settings="onQuotaOpenSettings"
                />
              </div>
              <button
                type="button"
                class="mode-select cli-model-btn"
                data-testid="composer-model"
                :disabled="modelButtonDisabled"
                :title="availableModelOptions.length ? $t('agent.model') : modelSelectorPlaceholder"
                :aria-label="$t('agent.model')"
                @click="openModelPalette"
                :class="{ placeholder: !availableModelOptions.length, open: modelPaletteVisible }"
                aria-haspopup="dialog"
                :aria-expanded="modelPaletteVisible ? 'true' : 'false'"
              >
                <svg class="toolbar-pill-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <rect x="7" y="7" width="10" height="10" rx="2"/>
                  <path d="M9.5 3.5V7M14.5 3.5V7M9.5 17v3.5M14.5 17v3.5M3.5 9.5H7M3.5 14.5H7M17 9.5h3.5M17 14.5h3.5"/>
                </svg>
                <span class="toolbar-pill-label" :title="modelButtonLabel">
                  <span class="toolbar-pill-model">{{ modelButtonModelText }}</span>
                  <span v-if="modelButtonEffortText" class="toolbar-pill-effort"> · {{ modelButtonEffortText }}</span>
                </span>
                <svg class="toolbar-pill-caret" width="8" height="8" viewBox="0 0 8 8" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1.5 2.5L4 5l2.5-2.5"/></svg>
              </button>
              <div v-if="showRunModeControl" class="run-mode-control">
                <button
                  type="button"
                  class="mode-select run-mode-btn"
                  data-testid="composer-run-mode"
                  :title="currentRunModeTitle"
                  :aria-label="currentRunModeTitle"
                  :aria-expanded="runModeMenuOpen ? 'true' : 'false'"
                  :disabled="!activeTab"
                  @click.stop="runModeMenuOpen = !runModeMenuOpen"
                  :class="{ open: runModeMenuOpen }"
                >
                  <svg class="toolbar-pill-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M12 3.5l7 2.5V12c0 4.4-2.9 7.8-7 9-4.1-1.2-7-4.6-7-9V6l7-2.5z"/>
                    <path d="M9 12l2.2 2.2L15.2 10"/>
                  </svg>
                  <span class="toolbar-pill-label">{{ currentRunModeLabel }}</span>
                  <svg class="toolbar-pill-caret" width="8" height="8" viewBox="0 0 8 8" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1.5 2.5L4 5l2.5-2.5"/></svg>
                </button>
                <template v-if="runModeMenuOpen">
                  <div class="run-mode-menu-backdrop" @click="runModeMenuOpen = false"></div>
                  <div class="run-mode-menu" role="menu">
                    <button
                      v-for="mode in availableRunModes"
                      :key="mode.id"
                      type="button"
                      role="menuitem"
                      @click="selectRunMode(mode.id)"
                      class="run-mode-menu-item"
                      :class="{ active: mode.id === currentRunModeId }"
                      :aria-checked="mode.id === currentRunModeId ? 'true' : 'false'"
                      :disabled="mode.disabled === true"
                      :title="runModeOptionTitle(mode)"
                    >
                      <span class="run-mode-menu-check" aria-hidden="true">{{ mode.id === currentRunModeId ? '✓' : '' }}</span>
                      <span class="run-mode-menu-label">{{ $t(mode.labelKey) }}</span>
                    </button>
                  </div>
                </template>
              </div>
              <div v-if="availableSessionControls.length" class="toolbar-session-wrap">
                <button
                  type="button"
                  class="mode-select session-options-btn"
                  data-testid="composer-session-options"
                  :title="$t('agent.sessionOptions')"
                  :aria-label="$t('agent.sessionOptions')"
                  :aria-expanded="sessionOptionsVisible ? 'true' : 'false'"
                  :disabled="sessionOptionsDisabled"
                  @click.stop="sessionOptionsVisible = !sessionOptionsVisible"
                  :class="{ open: sessionOptionsVisible }"
                >
                  <svg class="toolbar-pill-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M4 7h9M17 7h3M4 12h3M11 12h9M4 17h11M19 17h1"/>
                    <circle cx="15" cy="7" r="2"/>
                    <circle cx="9" cy="12" r="2"/>
                    <circle cx="17" cy="17" r="2"/>
                  </svg>
                  <span class="toolbar-pill-label">{{ $t('agent.sessionOptions') }}</span>
                </button>
                <SessionOptionsPopover
                  :visible="sessionOptionsVisible"
                  :title-key="profile.sessionControls?.titleKey || 'agent.sessionOptions'"
                  :controls="availableSessionControls"
                  @update:visible="sessionOptionsVisible = $event"
                  @update:control="onSessionControlUpdate"
                />
              </div>
            </div>
          </div>
          <!-- 状态区（ui-contract §3.1 / §3.2）：未配置渠道时常驻“未配置 + 去配置”；账号模式确实
               未登录时常驻“登录后可选 + 去登录”；发送被配置 / 就绪检查拦截后再换成拦截说明。 -->
          <div
            v-if="activeTab && composerStatus"
            class="cli-composer-status"
            role="status"
            :data-action="composerStatus.action"
          >
            <span>{{ $t(composerStatus.key) }}</span>
            <button type="button" class="cli-composer-settings" @click="openSettings">
              {{ composerStatus.action === 'login' ? $t('agent.composerOpenLogin') : $t('agent.composerOpenSettings') }}
            </button>
          </div>
          <input ref="fileInputRef" type="file" multiple style="display:none" @change="onFileSelect" />
          </div>
        </div>
        <SideAskComposer
          ref="sideAskComposerRef"
          v-show="dockMode === 'side_ask'"
          :scope-key="activeTab?.id || ''"
          :has-active-tab="Boolean(activeTab)"
          :active="Boolean(isPanelActive && dockMode === 'side_ask')"
          :main-thinking="Boolean(activeTab?.thinking)"
          :quote-text="sideAskQuote"
          :linked-thread-id="activeLinkedSideAsk?.threadId || ''"
          :linked-thread-title="activeLinkedSideAsk?.title || ''"
          @send="onSendSideAsk"
          @clear-quote="sideAskQuote = ''"
          @new-topic="onNewSideAskTopic"
          @preview-image="openImageLightbox"
        />
        </div>

        <div v-if="dragging" class="drop-mask">{{ $t('agent.dragFile') }}</div>
        <ImageLightbox
          :src="imageLightboxSrc"
          :images="imageLightboxList"
          :index="imageLightboxIndex"
          @close="closeImageLightbox"
          @prev="stepImageLightbox(-1)"
          @next="stepImageLightbox(1)"
        />
        <StatusBarMetrics
          :metrics="statusBarMetrics"
          :thinking-start="activeTab?.thinking ? (activeTab._thinkingStart || 0) : 0"
          :panel-active="isPanelActive"
          :compacting="false"
          :finalizing="Boolean(activeTab?._awaitingDone && !activeTab?.thinking)"
          :compact-disabled="!profile.capabilities.compact"
          :compact-hint-key="profile.i18n.autoCompactDesc"
          :compacting-key="profile.i18n.autoCompacting"
          :model-display="profile.statusBar.modelDisplay"
          :show-model="profile.statusBar.showModel !== false"
          :background-task-count="statusBarBackgroundTaskCount"
          :gitInteractive="profile.capabilities.git"
          @send-message="sendFromStatusBar"
          @git-click="showGitDrawer = true"
          @background-tasks-click="openBackgroundTasksDock"
        />
        <ConfirmDialog ref="confirmDialogRef" />
        <ManagePlugins
          v-if="profile.entries?.plugins?.apiPrefix"
          ref="managePluginsRef"
          :api-prefix="profile.entries.plugins.apiPrefix"
          @plugin-toggled="onCommandsChanged"
        />
        <ManageSkills
          v-if="profile.entries?.skills?.apiPrefix"
          ref="manageSkillsRef"
          :api-prefix="profile.entries.skills.apiPrefix"
          :cwd="activeProject?.cwd || ''"
          @skills-changed="onCommandsChanged"
        />
        <SessionInstructionDialog
          v-if="profile.capabilities.sessionInstruction"
          ref="sessionInstructionDialogRef"
          :theme-class="themeClass"
          @saved="refreshActiveSessionInstructionState"
        />
      </div>

      <slot name="dialogs" />

      <GitChangesDrawer
        v-if="profile.capabilities.git"
        v-model="showGitDrawer"
        :cwd="activeProject?.cwd || ''"
        :gitState="gitWorkspaceState"
      />
    </div>

    <ModelPalette
      :visible="modelPaletteVisible"
      :title-key="profile.modelPalette?.titleKey || 'agent.modelPaletteTitle'"
      :models="modelPaletteModels"
      :current-model="runtimeModelValue"
      :efforts="modelPaletteEfforts"
      :current-effort="activeTab?.effort || ''"
      :effort-disabled="modelPaletteEffortDisabled"
      :effort-note-key="modelPaletteEffortNoteKey"
      :version-hint-key="modelPaletteVersionHintKey"
      :show-thinking="Boolean(profile.modelPalette?.showThinking)"
      :thinking="thinkingEnabled"
      empty-key="agent.composerNotConfigured"
      :disabled-reason-key="modelPaletteDisabledReasonKey"
      @confirm="onModelPaletteConfirm"
      @cancel="onModelPaletteCancel"
      @hover="onModelPaletteHover"
      @toggle-thinking="toggleThinking"
      @effort-change="onModelPaletteEffortChange"
    />
  </div>
</template>

<script setup>

import { ref, shallowRef, computed, onMounted, onUnmounted, onBeforeUnmount, onActivated, onDeactivated, nextTick, watch, inject, provide } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import { inputDockAnchorId } from '../../../workbench/inputDockShell.mjs'
import {
  applyCliAgentDefaultSelections,
  hasProfileIpc,
  isConfigurationSendRejection,
  resolveComposerOptions,
  resolveEffortOptions,
  resolveProfileIpc,
  resolveRunMode,
  runModeQueryValue,
} from './cliAgentPanelProfile.mjs'
import { presentRunModes } from '../utils/runModePresentation.mjs'
import { computeRuntimeHighWaterTrim, isProtectedRuntimeMessage } from '../utils/runtimeMessageTrim.mjs'
import { createElasticHistoryWindow } from '../utils/elasticHistoryWindow.mjs'
import { clearStalePendingToolMessage } from '../utils/historyHelpers.mjs'

defineOptions({ name: 'CliAgentPanelShell' })
const props = defineProps({
  profile: { type: Object, required: true },
  settingsComponent: { type: [Object, Function], required: true },
  messageItemComponent: { type: [Object, Function], default: null },
})
const profile = props.profile
const settingsComponent = props.settingsComponent
const resolvedMessageItemComponent = computed(() => (
  props.messageItemComponent || profile.messageItemComponent || undefined
))
const invoke = (name, ...args) => resolveProfileIpc(profile.ipc, name)?.(...args)
const listen = (name, callback) => resolveProfileIpc(profile.ipc, name)?.(callback)
const embedded = inject('codehubEmbedded', false)
const openSharedSettings = inject('codehubOpenSharedSettings', null)
const codehubActiveAgent = inject('codehubActiveAgent', null)
const codehubSurfaceState = inject('codehubSurfaceState', null)
const codehubSetAgentSidebarMode = inject('codehubSetAgentSidebarMode', null)
const isPanelActive = computed(() => (
  (!codehubSurfaceState || codehubSurfaceState.value?.active !== false)
  && (!codehubActiveAgent || codehubActiveAgent.value === profile.agentKey)
))

// 输入 dock（T4，设计 6.1）：composer 经 v-show 保活隐藏，anchorId 即输入区锚点。
// anchorId / agentType 使用注册表里的 agent key，保证 codeHub 能激活正确锚点。
const codehubInputDock = inject('codehubInputDock', null)
const dockAnchorId = inputDockAnchorId(profile.agentKey)
const dockMode = computed(() => codehubInputDock?.mode?.value || 'chat')
onMounted(() => {
  codehubInputDock?.registerAnchor?.(dockAnchorId, profile.agentKey)
  window.addEventListener('mindcraft-jump-to-session', onExternalSessionJump)
})
onBeforeUnmount(() => codehubInputDock?.unregisterAnchor?.(dockAnchorId))
watch(dockMode, mode => {
  if (mode === 'chat') nextTick(() => focusChatInput())
  else if (mode === 'side_ask') nextTick(() => {
    if (isPanelActive.value) sideAskComposerRef.value?.focus?.()
  })
})

const sideAskComposerRef = ref(null)
const sideAskQuote = ref('')
const sideAskLinkTick = ref(0)

function focusChatInput() {
  if (!isPanelActive.value) return
  inputEl.value?.focus()
}
const isReady = ref(false)

// 组件（复用 agentCommon 共享件）
import ProjectTabs from '../components/ProjectTabs.vue'
import HistorySidebar from '../components/HistorySidebar.vue'
import MessageList from '../components/messages/MessageList.vue'
import ConfirmDialog from '../components/ConfirmDialog.vue'
import OrchestratorPanel from '../OrchestratorPanel.vue'
import TopDock from '../TopDock.vue'
import BackgroundTasksPanel from './BackgroundTasksPanel.vue'
import ImageAttachmentBar from '../components/ImageAttachmentBar.vue'
import ImageLightbox from '../components/ImageLightbox.vue'
import StatusBarMetrics from '../components/StatusBarMetrics.vue'
import GitChangesDrawer from '../components/GitChangesDrawer.vue'
import { useGitWorkspaceChanges } from '../composables/useGitWorkspaceChanges.js'
import ScrollToBottom from '../components/ScrollToBottom.vue'
import ScrollToPrevMsg from '../components/ScrollToPrevMsg.vue'
import ComposerSlashPopup from './ComposerSlashPopup.vue'
import ComposerMentionPopup from './ComposerMentionPopup.vue'
import ComposerPlusMenu from './ComposerPlusMenu.vue'
import SideAskComposer from './SideAskComposer.vue'
import VoiceMicButton from './VoiceMicButton.vue'
import { useVoiceDictation } from '../composables/useVoiceDictation.js'
import {
  INSERT_TO_PROJECT_EVENT,
  clearLinkedSideAskThread,
  consumePendingProjectInsert,
  dispatchSideAskRequest,
  extractProjectContextSnapshot,
  getLinkedSideAskThread,
  matchesProjectInsertTarget,
} from '../utils/sideAskBus.mjs'
import PanelTopBar from './PanelTopBar.vue'
import TaskPanel from './TaskPanel.vue'
import { prepareTaskStateForUserTurn } from '../utils/taskPanelState.mjs'
import ModelPalette from './ModelPalette.vue'
import SessionOptionsPopover from './SessionOptionsPopover.vue'
import ComposerQuotaPopover from './ComposerQuotaPopover.vue'
import ManagePlugins from './managers/ManagePlugins.vue'
import ManageSkills from './managers/ManageSkills.vue'
import SessionInstructionDialog from './managers/SessionInstructionDialog.vue'
import { useComposerAssist } from '../composables/useComposerAssist.js'
import { useComposerCommands } from '../composables/useComposerCommands.js'
import { useSessionInstruction } from '../composables/useSessionInstruction.js'
import { useModelPalette } from '../composables/useModelPalette.js'
import { effortLabelKey, shortModelName } from '../utils/modelDisplay.mjs'

// Composables and provider behavior arrive through the panel profile.
const { stream: useAgentStream, tabs: useTabs, history: useHistory } = profile.composables
const runtime = profile.runtime
const history = profile.history
import { useInputHistory } from '../composables/useInputHistory.js'
import { useSessionRefresh } from '../composables/useSessionRefresh'
import { useSessionDraft } from '../composables/useSessionDraft.js'
import {
  buildStatusBarMetricsView,
  hasAgentStatusBarSnapshot,
  useAgentMetricsController,
} from '../composables/useAgentMetricsController.js'
import { canFlushQueuedInputTarget, resolveQueuedInputFlushTarget, shouldQueueRejectedInput } from '../utils/queuedInputFlush.mjs'
import { deriveTabBackgroundTasks } from '../utils/backgroundTasksModel.mjs'
import { findChatBySessionId } from '../utils/sessionRouting.mjs'
import {
  isEditToolName,
  isReadToolName,
  isWriteToolName,
} from '../utils/toolNameMatchers.mjs'

// Shared composables
import { useScrollBottom } from '../composables/useScrollBottom.js'
import { useImageAttachments } from '../composables/useImageAttachments.js'
import { mergeAgentMetrics } from '../utils/agentMetricsMerge.mjs'
import { attachTurnTokensToLastRenderableMessage, hasMeaningfulTurnTokens } from '../utils/turnTokensAttachment.mjs'
import { useClaudeThemeStore } from '../../../stores/claudeTheme.js'
import { useAppPreferencesStore } from '../../../stores/useAppPreferencesStore.js'
import { shouldTriggerSendOnKeydown } from '../../../settings/appPreferences.mjs'
import { countVisibleUserMessages, isVisibleUserMessage } from '../utils/visibleUserMessages.mjs'
import { findTurnAuthFailure, isAuthFailureSystemHint, isAuthFailureText, isErrorShapedMessage } from '../utils/turnFailureModel.mjs'
import { resolveToolMeta, resolveToolLabel, resolveToolIconKey } from '../tools/toolMeta.js'
import { safeIpcPayload } from '../utils/helpers.js'
import { playDoneSound } from '../utils/playDoneSound.js'
import { playAskSound } from '../utils/playAskSound.js'
import {
  extractLatestTurnSummary,
  formatPermissionSummary,
  sendAgentDesktopNotification,
} from '../utils/desktopNotification.mjs'
import { getActivationId } from '../utils/activationContext.js'
import { log as debugLog } from '../utils/rendererDebug.mjs'
import { createMetricsDedupTracker } from '../utils/metricsDedupHelper.js'
import { buildProjectTabSummary, getCwdBasename } from '../utils/projectTabSummary.mjs'
import { useTextareaAutosize } from '../composables/useTextareaAutosize.js'
import { useChatScrollState } from '../composables/useChatScrollState.js'
import { useChunkedHistoryMount } from '../composables/useChunkedHistoryMount.js'
import { useScheduledSessionRefresh } from '../composables/useScheduledSessionRefresh.js'
import { shouldPlayNotificationSound } from '../runtime/agentNotificationGate.mjs'
import { canHydrateChatFromDisk } from '../utils/historyHydrationAuthority.mjs'
import { ensureCliAgentProjectForOrchestration } from '../utils/orchestrationMaterialization.mjs'
import * as sessionHierarchyModel from '../utils/sessionHierarchyModel.mjs'

const themeStore = useClaudeThemeStore()
const appPrefs = useAppPreferencesStore()
const themeClass = computed(() => `cc-theme-${themeStore.theme}`)
const router = useRouter()
const { t, locale } = useI18n()

// 默认模型/模式/effort（运行时 conf；AGENT_QUERY 主进程亦会兜底）
const defaultModel = ref('')
const providerDefaults = ref({})
const modelDefaultsLoadFailed = ref(false)
async function loadModelDefaults() {
  modelDefaultsLoadFailed.value = false
  try {
    const defaults = profile.loadDefaults
      ? await profile.loadDefaults({ invoke })
      : { model: await invoke('getModel') || '' }
    providerDefaults.value = defaults && typeof defaults === 'object' ? defaults : {}
    defaultModel.value = String(providerDefaults.value.model || '').trim()
  } catch (_) {
    providerDefaults.value = {}
    defaultModel.value = ''
    modelDefaultsLoadFailed.value = true
  }
}

// 可选的慢速 defaults（Codex CLI 版本/能力）不阻塞首屏。profile 只返回需要
// 补充的字段；providerDefaults watcher 会刷新 effort controls 和运行时状态。
async function loadDeferredModelDefaults() {
  if (typeof profile.loadDeferredDefaults !== 'function') return
  try {
    const deferred = await profile.loadDeferredDefaults({ invoke })
    if (!deferred || typeof deferred !== 'object') return
    providerDefaults.value = { ...providerDefaults.value, ...deferred }
  } catch (_) {
    // 首屏已有 SQLite/runtime 配置；后台能力失败不覆盖它，也不影响 loading。
  }
}

function imageDataUrlToBase64(dataUrl = '') {
  if (!dataUrl || typeof dataUrl !== 'string') return ''
  const idx = dataUrl.indexOf('base64,')
  if (idx < 0) return ''
  return dataUrl.slice(idx + 'base64,'.length)
}

/** UI 内容 blocks（渲染用；主进程实际收 prompt + images base64） */
function buildUserContentBlocks(text, imgs = [], files = []) {
  const blocks = []
  const trimmed = (text || '').trim()
  if (trimmed) blocks.push({ type: 'text', text: trimmed })

  for (const img of Array.isArray(imgs) ? imgs : []) {
    const data = imageDataUrlToBase64(img?.dataUrl || '')
    if (!data) continue
    blocks.push({
      type: 'image',
      source: {
        type: 'base64',
        media_type: img?.mediaType || 'image/png',
        data,
      },
    })
  }

  for (const f of Array.isArray(files) ? files : []) {
    blocks.push({
      type: 'file',
      source: {
        filename: f?.name || t('agent.file'),
        size: f?.size || 0,
      },
    })
  }

  return blocks
}

const codehubSwitchToAgent = inject('codehubSwitchToAgent', null)
const initializing = ref(true)

// 跨 agent 跳转目标由 profile 声明；embedded 下通常由 host 处理。


const MAX_MESSAGES = history.maxMessages
const MAX_EXPANDED_MESSAGES = 1200
const MAX_WORKBENCH_BOUNDARY_SPAN = 100
const MAX_EMPTY_META_PAGE_SKIPS = 6
const LOAD_OLDER_COOLDOWN_MS = 120
const WORKBENCH_STANDALONE_DETAIL_KINDS = new Set(['orchestrator', 'agent', 'plan', 'question'])

function isContiguousWorkbenchStep(msg) {
  if (!msg || msg.role !== 'tool') return false
  if (msg.status === 'error' || msg._isSubagent || msg._isOrchestrator) return false
  const protocolType = String(msg.toolName || msg.rawType || '').trim().toLowerCase()
  if (protocolType === 'error') return false
  const meta = resolveToolMeta({
    toolName: msg.toolName,
    rawType: msg.rawType,
    activityLabel: msg.activityLabel,
    serverName: msg.serverName,
    mcpToolName: msg.mcpToolName,
    text: msg.text,
  })
  return !WORKBENCH_STANDALONE_DETAIL_KINDS.has(meta.detailKind) && meta.group !== 'agent'
}

const elasticHistory = createElasticHistoryWindow({
  maxSessions: 8,
  maxBufferedPerSession: MAX_EXPANDED_MESSAGES,
  baseLimit: MAX_MESSAGES,
  expandedLimit: MAX_EXPANDED_MESSAGES,
  maxWorkbenchSpan: MAX_WORKBENCH_BOUNDARY_SPAN,
  isContiguousWorkbenchStep,
})
const lastObservedScrollTopByChat = new Map()
let projectCounter = 0
let chatCounter = 0
let msgId = 0

const nextMsgId = () => ++msgId
function touchChatUpdatedAt(tab) {
  if (tab) tab.updatedAt = Date.now()
}

/**
 * 流式输出 / 后台工具执行途中的消息入口：只追加消息、不刷新时间戳、不重排会话列表。
 * 会话置顶只发生在三个离散边界——人类发送（sendMessage）、编排唤醒（onOrchestrateEnsureSession）、
 * 本轮收尾（各家 stream 的 onAgentDone）；途中每条 tool / thinking / assistant 消息都重排
 * 会让左侧列表在整轮运行期间持续跳动。
 */
function pushTabMessage(tab, msg) {
  if (!tab) return
  tab.messages.push(msg)
  bumpScrollCount()
}
const nextProjectId = () => `proj-${++projectCounter}`
const nextChatId = () => `chat-${++chatCounter}`
const nextTabId = () => nextChatId()

const projects = ref([])
const activeProjectId = ref(null)
const activeChatId = ref(null)
const showGitDrawer = ref(false)
const gitWorkspaceState = useGitWorkspaceChanges((err) => {
  console.error('[GitWorkspace]', err)
})
const NOOP = () => {}
const inputText = ref('')
const inputEl = ref(null)
let lastInputSyncedValue = ''
const textareaAutosize = useTextareaAutosize()
function syncTextareaDomValue(val) {
  const el = inputEl.value
  const str = typeof val === 'string' ? val : ''
  if (el && el.value !== str) el.value = str
}
watch(inputEl, (el) => {
  if (!el) return
  syncTextareaDomValue(inputText.value)
  textareaAutosize.bindTextarea(el)
}, { immediate: true })
const { handleHistoryKeydown, pushToHistory, resetHistory } = useInputHistory()
const isComposing = ref(false)

function findChatById(chatId) {
  if (!chatId) return null
  for (const project of projects.value || []) {
    const chat = (project?.chats || []).find(c => c.id === chatId)
    if (chat) return chat
  }
  return null
}

const sessionDraft = useSessionDraft({
  inputText,
  getActiveChat: () => activeTab.value,
  labelPrefix: `${profile.logTag}.`,
})
const persistActiveInputDraft = sessionDraft.persistActiveDraftNow
const persistActiveInputDraftAsync = sessionDraft.persistActiveDraftAsync

function applyVoiceComposerText(nextText, caretPos) {
  const str = typeof nextText === 'string' ? nextText : ''
  lastInputSyncedValue = str
  syncTextareaDomValue(str)
  if (inputText.value !== str) inputText.value = str
  const el = inputEl.value
  if (el && Number.isInteger(caretPos) && typeof el.setSelectionRange === 'function') {
    try { el.setSelectionRange(caretPos, caretPos) } catch (_) {}
  }
  textareaAutosize.scheduleResize()
}

const voiceDictation = useVoiceDictation({
  getTextarea: () => inputEl.value,
  getText: () => (inputEl.value ? inputEl.value.value : (inputText.value || '')),
  setText: applyVoiceComposerText,
  getScopeKey: () => activeTab.value?.id || '',
  onCommitScopeDraft: (originChatId, committedText) => {
    const targetChat = findChatById(originChatId)
    if (targetChat) {
      void sessionDraft.persistDraftForChat(targetChat, committedText)
    }
  },
  onAutoSend: () => {
    void sendMessage()
  },
  isDisabled: () => Boolean(
    !activeProject.value?.cwdLocked
    || !activeTab.value
    || (typeof isActiveTabHistoryDeferred !== 'undefined' && isActiveTabHistoryDeferred.value),
  ),
  isActive: () => Boolean(isPanelActive.value && dockMode.value === 'chat'),
  priority: 20,
})

watch([isPanelActive, dockMode], ([panelActive, mode]) => {
  if ((!panelActive || mode !== 'chat') && voiceDictation.isListening.value) {
    voiceDictation.flushAndStopOnScopeChange()
  }
})

let newChatLock = false
let _unregAgentEvent = null
const _metricsTracker = createMetricsDedupTracker()
const _metricsJustSent = new Map() // sessionId -> timestamp
const METRICS_DEDUP_TTL_MS = 300
const msgRefs = {}

async function switchToAgent(agentKey, navigation = null) {
  if (codehubSwitchToAgent) codehubSwitchToAgent(agentKey, navigation)
  else router.push('/main/' + agentKey)
}

const projectsDirWatcher = null

const activeMsgContainer = ref(null)
const messageListRef = ref(null)
const { show: showScrollBottomBtn, newMsgCount, onScroll: onScrollHook, scrollToBottom: scrollToBottomActive, scrollOrBump, bumpCount: bumpScrollCount, syncLayout } = useScrollBottom(activeMsgContainer)

// 跨 chat 滚动状态保存/恢复
const {
  saveScroll: saveChatScroll,
  restoreScroll: restoreChatScroll,
  clearScroll: clearChatScroll,
  getSavedScroll: getSavedChatScroll,
} = useChatScrollState({ getScrollEl: (chatKey) => msgRefs[chatKey], syncLayout })

const CHUNKED_HISTORY_INITIAL_BATCH = 14
const chunkedHistoryMount = useChunkedHistoryMount({
  getScrollEl: (chatId) => msgRefs[chatId],
  getActiveChatId: () => activeChatId.value,
})

// 共享 session 刷新调度（按 project cooldown + 延迟去重）
const sidebarLoading = ref(false)
const sidebarRefreshing = ref(false)
const initialScanProjectId = ref('')
const { refreshSessions, cancelScheduledRefresh } = useScheduledSessionRefresh({
  getActiveProject: () => activeProject.value,
  isRefreshing: sidebarRefreshing,
  setRefreshing: (v) => { sidebarRefreshing.value = v },
  refreshProject: (p) => refreshProjectSessionsInBackground(p),
  setLoading: (v) => { sidebarLoading.value = v },
  perfLabel: profile.logTag,
})
const showScrollPrevBtn = ref(false)
let scrollPrevCurrentId = null

const activeProject = computed(() => projects.value.find(p => p.id === activeProjectId.value) || null)
const activeTab = computed(() => {
  const p = activeProject.value
  if (!p) return null
  return (p.chats || []).find(c => c.id === activeChatId.value) || null
})

const {
  pendingImages, imageLightboxSrc, imageLightboxList, imageLightboxIndex, dragging, fileInputRef,
  removeAt, openImageLightbox, stepImageLightbox, closeImageLightbox,
  onDrop, dispose, addImageClick, onFileSelect, onPaste,
  getImagesForScope: getPendingImagesForScope,
  clearScope: clearPendingImagesForScope,
  releaseScope: releasePendingImagesForScope,
  clearAllScopes: clearAllPendingImageScopes,
} = useImageAttachments({ getActiveTab: () => activeTab.value })

function releaseTabAttachmentMemory(chatId) {
  if (!chatId) return
  releasePendingImagesForScope(chatId)
  sideAskComposerRef.value?.releaseScope?.(chatId)
}

let currentBoundMsgEl = null
let currentBoundMsgChatId = null
function setActiveMsgRef(el) {
  if (!el) {
    if (currentBoundMsgChatId != null && msgRefs[currentBoundMsgChatId] === currentBoundMsgEl) {
      delete msgRefs[currentBoundMsgChatId]
    }
    if (activeMsgContainer.value === currentBoundMsgEl) {
      activeMsgContainer.value = null
    }
    currentBoundMsgEl = null
    currentBoundMsgChatId = null
    return
  }
  const id = activeChatId.value
  currentBoundMsgEl = el
  currentBoundMsgChatId = id
  if (id != null) msgRefs[id] = el
  if (activeMsgContainer.value !== el) activeMsgContainer.value = el
}

function smartScrollBottom(chatId, smooth = false) {
  const id = chatId || activeChatId.value
  requestAnimationFrame(() => {
    if (id === activeChatId.value) {
      scrollToBottomActive(smooth)
      return
    }
    const el = msgRefs[id]
    if (!el) return
    el.scrollTo({ top: 999999, behavior: 'instant' })
  })
}

const STREAM_SCROLL_THROTTLE_MS = 100
let streamScrollTimer = null
let streamScrollRaf = null
let streamScrollLastAt = 0
let streamScrollPendingSmooth = false

function flushActiveStreamScroll() {
  streamScrollRaf = null
  const smooth = streamScrollPendingSmooth
  streamScrollPendingSmooth = false
  streamScrollLastAt = Date.now()
  scrollOrBump(smooth)
}

// 智能滚动：活跃 tab 用 100ms 节流 + instant 滚底（尊重用户上翻位置），避免流式每 chunk 重启平滑滚动动画；
// 后台 tab 未挂载 DOM，切入时由 restoreChatScroll 定位，跳过后台无效回流。
function smartScrollToBottom(chatId, smooth = false) {
  const id = chatId || activeChatId.value
  if (id !== activeChatId.value) return
  if (smooth) streamScrollPendingSmooth = true
  if (streamScrollTimer || streamScrollRaf) return
  const elapsed = Date.now() - streamScrollLastAt
  const delay = Math.max(0, STREAM_SCROLL_THROTTLE_MS - elapsed)
  if (delay === 0) {
    streamScrollRaf = requestAnimationFrame(flushActiveStreamScroll)
    return
  }
  streamScrollTimer = setTimeout(() => {
    streamScrollTimer = null
    if (id !== activeChatId.value) {
      streamScrollPendingSmooth = false
      return
    }
    streamScrollRaf = requestAnimationFrame(flushActiveStreamScroll)
  }, delay)
}

function jumpToMessage(messageId, { behavior = 'auto' } = {}) {
  if (messageId == null) return
  const el = activeMsgContainer.value
  if (!el) return
  let row = el.querySelector(`.msg-row[data-msg-id="${messageId}"]`)
  if (!row) {
    const normalizedId = String(messageId)
    row = [...el.querySelectorAll('.msg-row[data-msg-ids]')].find(candidate => (
      String(candidate.dataset.msgIds || '').split(/\s+/).includes(normalizedId)
    )) || null
  }
  if (!row) return
  messageListRef.value?.revealMessage?.(messageId)
  row.scrollIntoView({ behavior, block: 'start' })
}

function shellPendingInteractionKind(message) {
  if (message?.detailKind === 'plan' || message?.planReview) return 'plan'
  if (message?.detailKind === 'question') return 'question'
  const name = String(message?.toolName || '').toLowerCase()
  if (['exitplanmode', 'exit_plan_mode'].includes(name)) return 'plan'
  if (['askuserquestion', 'ask_user_question'].includes(name)) return 'question'
  return 'permission'
}

function findPendingShellInteraction(messages) {
  const list = Array.isArray(messages) ? messages : []
  for (let index = list.length - 1; index >= 0; index -= 1) {
    const message = list[index]
    if (message?.role !== 'tool' || message.status !== 'pending') continue
    if (message.askAnswered || message.askCancelled || message.planReviewAnswered || message.permissionExpired) continue
    return message
  }
  return null
}

function shellPendingToolSummary(message) {
  let input = message?.input && typeof message.input === 'object' ? message.input : null
  if (!input && typeof message?.text === 'string' && message.text.trim().startsWith('{')) {
    try { input = JSON.parse(message.text) } catch (_) { input = null }
  }
  return String(
    message?.permDesc || message?.bashCmd || message?.description
    || input?.command || input?.cmd || input?.CommandLine || input?.path || input?.file_path
    || message?.toolName || message?.title || 'tool',
  ).replace(/\s+/g, ' ').trim().slice(0, 90)
}

const pendingShellInteraction = computed(() => findPendingShellInteraction(activeTab.value?.messages))
const pendingShellInteractionText = computed(() => {
  const message = pendingShellInteraction.value
  const kind = shellPendingInteractionKind(message)
  if (kind === 'question') return t('agent.pendingInteractionQuestion')
  if (kind === 'plan') return t('agent.pendingInteractionPlan')
  return t('agent.pendingInteractionPermission', { summary: shellPendingToolSummary(message) })
})
function locatePendingShellInteraction() {
  const message = pendingShellInteraction.value
  if (!message) return
  message._userToggledExpanded = false
  message.expanded = true
  nextTick(() => jumpToMessage(message.id, { behavior: 'smooth' }))
}

// ── 统一 project tab summary ──
const projectTabSummaries = computed(() => {
  return projects.value.map(p =>
    buildProjectTabSummary(p, {
      getName: (proj) => getCwdBasename(proj.cwd) || t('codehub.noFolder'),
    })
  )
})
// 历史侧栏与项目 Tab 共用同一 runningCount 投影，不另建运行状态。
const activeProjectRunningCount = computed(() => {
  return projectTabSummaries.value.find(project => project.id === activeProjectId.value)?.runningCount || 0
})

// Tool helpers（共享 toolMeta + codeX 匹配器：归一协议同构）
function isWriteTool(name) { return isWriteToolName(name) }
function isEditTool(name) { return isEditToolName(name) }
function isBashTool(name) { return ['shell', 'bash', 'execute', 'command_execution', 'powershell'].includes((name || '').toLowerCase()) }
function isReadTool(name) { return isReadToolName(name) }

function toolIcon(name) {
  return resolveToolIconKey(name)
}
function toolLabel(name) {
  const meta = resolveToolMeta(name)
  return (meta.labelKey ? t(meta.labelKey) : meta.label) || name || t('agent.toolLabel')
}

function inferToolFailureFromText(toolName, text) {
  if (!text) return false
  const lower = text.toLowerCase()
  if (isBashTool(toolName)) return /(error|failed|exception|not found|no such)/i.test(lower) && text.length < 500
  return false
}

function createToolMessage(opts) {
  const msg = { id: nextMsgId(), role: 'tool', status: opts.status || 'done', ...opts }
  return msg
}

function createNewChat() {
  const id = nextChatId()
  // 同一时刻初始化创建/更新时间：新会话（含未发消息的草稿）按「更新时间 → 创建时间」倒序稳定排在最顶部
  const now = Date.now()
  return {
    id, name: t('chat.newChat'), sessionId: `${profile.sessionPrefix}${id}-${now}`,
    cwd: activeProject.value?.cwd || '',
    createdAt: now,
    updatedAt: now,
    draftText: '',
    inputHistory: [],
    thinking: false, messages: [], currentAssistantId: null,
    metrics: null,
    model: defaultModel.value || null,
    runMode: providerDefaults.value.runMode || profile.defaultRunMode,
    effort: providerDefaults.value.thoughtLevel || providerDefaults.value.effort || profile.effort.default || null,
    _thinkingStart: null,
    _awaitingDone: false,
    cliSessionId: '', filePath: '',
    hasMoreHistory: false,
    currentPage: 0,
    pageSize: history.pageSize,
    _messagesLoaded: true,
  }
}

function markMessagesFromHistory(messages) {
  for (const message of Array.isArray(messages) ? messages : []) {
    if (!message || typeof message !== 'object') continue
    try {
      Object.defineProperty(message, '_fromHistory', {
        value: true, writable: true, configurable: true, enumerable: false,
      })
    } catch (_) { /* 冻结的历史对象只需保持只读，不参与后台任务推导 */ }
  }
  return messages
}

function makeRestoredChat(c, messages) {
  const authHintText = typeof t === 'function' ? t('agent.authFailureHint') : ''
  const restoredMessages = (Array.isArray(messages) ? messages : []).filter(m => !(
    m && m.role === 'system'
    && (
      m._authFailure === true
      || (
        m._action === 'settings'
        && (authHintText
          ? m.text === authHintText
          : (m.text === 'API Key 无效或没有权限，请检查当前渠道。' || m.text === 'The API Key is invalid or has no permission. Check the current channel.'))
      )
    )
  ))
  const n = Math.min(MAX_MESSAGES, restoredMessages.length)
  const msgs = markMessagesFromHistory(restoredMessages.slice(-n))
  return {
    id: c.id, name: c.name, sessionId: c.sessionId,
    cwd: c.cwd || '',
    thinking: false, messages: msgs, currentAssistantId: null,
    metrics: runtime.sanitizePersistedMetrics(c.metrics),
    model: c.model || c.metrics?.model || null,
    runMode: resolveRunMode(profile, c.runMode || providerDefaults.value.runMode).id,
    effort: c.effort || providerDefaults.value.thoughtLevel || providerDefaults.value.effort || profile.effort.default || null,
    _modelExplicit: Boolean(c._modelExplicit),
    _effortExplicit: Boolean(c._effortExplicit),
    // 冷启动恢复不延续运行态计时或 turn lock（异常退出防幽灵运行态/死锁，仅主进程 getActiveRuns 对账点亮）
    _thinkingStart: null,
    _awaitingDone: false,
    cliSessionId: c.cliSessionId || '', filePath: c.filePath || '',
    createdAt: c.createdAt ?? null, updatedAt: c.updatedAt ?? null, fileSize: c.fileSize ?? null,
    titleSource: c.titleSource || (c._userRenamed ? 'user' : ''),
    _userRenamed: Boolean(c._userRenamed),
    // resume 绑定由 provider 主进程维护；重启后每轮携带 tab.cliSessionId。
    _resumeAllowed: c._resumeAllowed !== false,
    hasMoreHistory: false,
    currentPage: 0,
    pageSize: history.pageSize,
    // 旧面板状态没有这个字段时维持原行为；已绑定磁盘转录且未内联消息时一律置 false 交由懒加载
    _messagesLoaded: ((c.cliSessionId || c.filePath) && !msgs.length)
      ? false
      : (typeof c._messagesLoaded === 'boolean' ? c._messagesLoaded : Boolean(msgs.length)),
    _restoredFromPanelState: Boolean(c._restoredFromPanelState),
  }
}

function getChatSortTime(chat) {
  const value = chat?.updatedAt || chat?.createdAt
  if (!value) return 0
  const time = new Date(value).getTime()
  return Number.isFinite(time) ? time : 0
}

function sortChatsByRecency(chats = []) {
  return chats.sort((a, b) => getChatSortTime(b) - getChatSortTime(a))
}

function getLatestChatId(chats = []) {
  return sortChatsByRecency([...(chats || [])])[0]?.id || null
}

/** 扫描 summary → chat 对象（chatKey=cliSessionId 稳定派生 id/sessionId） */
function buildChatFromSessionSummary(summary) {
  const chatKey = String(summary.chatKey || summary.cliSessionId || `${profile.sessionPrefix}${nextChatId()}-${Date.now()}`)
  const chatId = `chat-${chatKey}`
  // 摘要 chatKey 可能已是最终 sessionId（如编排会话 session-orch-*，或主进程返回的
  // <provider>-session-*）：避免二次拼接 provider 前缀造成扫描与运行态会话 id 分叉。
  const sessionId = chatKey.startsWith(profile.sessionPrefix) || chatKey.startsWith('session-')
    ? chatKey
    : `${profile.sessionPrefix}${chatKey}`
  const isUserTitle = summary.titleSource === 'user' || summary._userRenamed === true
  const nextSize = Number(summary.size ?? summary.fileSize) || 0
  return makeRestoredChat({
    id: chatId,
    name: summary.title || `${t('chat.sessionPrefix')}${String(chatKey).slice(-8)}`,
    sessionId,
    cliSessionId: summary.cliSessionId || chatKey,
    filePath: summary.filePath || '',
    cwd: summary.cwd || '',
    createdAt: null,
    updatedAt: summary.updatedAt || null,
    fileSize: nextSize > 0 ? nextSize : null,
    metrics: null,
    titleSource: isUserTitle ? 'user' : 'provider',
    _userRenamed: isUserTitle,
    _resumeAllowed: true,
  }, [])
}

function findChatBySessionKey(sessionId) {
  return findChatBySessionId({
    sessionId,
    projects: projects.value,
    tabs: activeProject.value?.chats || [],
  })?.tab || null
}

function isCroppedNoticeMessage(msg) {
  return Boolean(msg && (msg[history.croppedNoticeField] || msg._historyCroppedNotice))
}

/** 顶部历史提示条：仍有更早历史时渲染可点击胶囊，触底且截断时保留静态起点提示，完整到顶后移除 */
function buildHistoryCroppedNotice(chat = null, { hasMore = null, truncated = null, loading = false } = {}) {
  const canLoadMore = hasMore != null ? Boolean(hasMore) : Boolean(chat?.hasMoreHistory)
  const isTruncated = truncated != null
    ? Boolean(truncated)
    : Boolean(chat?._diskTruncated || chat?._bufferTruncated)
  if (!canLoadMore && !isTruncated) return null
  if (canLoadMore) {
    return {
      id: nextMsgId(),
      role: 'system',
      [history.croppedNoticeField]: true,
      _historyCroppedNotice: true,
      _loadOlderAction: true,
      _loadingOlder: Boolean(loading),
      text: t('agent.loadOlderHistory'),
    }
  }
  return {
    id: nextMsgId(),
    role: 'system',
    [history.croppedNoticeField]: true,
    _historyCroppedNotice: true,
    _loadOlderAction: false,
    _loadingOlder: false,
    text: `⚠️ ${t('agent.historyStartReached')}`,
  }
}

function syncHistoryTopNotice(chat) {
  if (!chat || !Array.isArray(chat.messages)) return
  const hasLeading = isCroppedNoticeMessage(chat.messages[0])
  const canLoadMore = Boolean(chat.hasMoreHistory)
  const isTruncated = Boolean(chat._diskTruncated || chat._bufferTruncated)
  if (!canLoadMore && !isTruncated) {
    if (hasLeading) chat.messages.shift()
    return
  }
  if (hasLeading) {
    const notice = chat.messages[0]
    notice[history.croppedNoticeField] = true
    notice._historyCroppedNotice = true
    if (canLoadMore) {
      notice._loadOlderAction = true
      notice._loadingOlder = Boolean(chat.loadingMore)
      notice.text = t('agent.loadOlderHistory')
    } else {
      notice._loadOlderAction = false
      notice._loadingOlder = false
      notice.text = `⚠️ ${t('agent.historyStartReached')}`
    }
    return
  }
  const built = buildHistoryCroppedNotice(chat, {
    hasMore: canLoadMore,
    truncated: isTruncated,
    loading: Boolean(chat.loadingMore),
  })
  if (built) chat.messages.unshift(built)
}

function ensureUniqueMessageIds(tab, incoming) {
  const existingIds = new Set()
  for (const m of Array.isArray(tab?.messages) ? tab.messages : []) {
    if (m && m.id !== null && m.id !== undefined) existingIds.add(m.id)
  }
  for (const m of Array.isArray(incoming) ? incoming : []) {
    if (!m || typeof m !== 'object') continue
    if (m.id === null || m.id === undefined || existingIds.has(m.id)) {
      m.id = nextMsgId()
    }
    existingIds.add(m.id)
  }
  return incoming
}

function sanitizePagedHistoryMessages(messages) {
  for (const m of Array.isArray(messages) ? messages : []) {
    clearStalePendingToolMessage(m)
    if (m?.role === 'tool' && m.status === 'running') {
      m.status = 'done'
    }
  }
  return messages
}

function compactTabHistoryToBase(tab) {
  if (!tab || !Array.isArray(tab.messages) || !tab.messages.length) return false
  if (chunkedHistoryMount.hasPendingMount(tab)) chunkedHistoryMount.discardMount(tab)
  const keepProtected = (tab.thinking || tab._awaitingDone)
    ? (msg => isProtectedRuntimeMessage(msg, tab.currentAssistantId))
    : null
  const outcome = elasticHistory.compactToBase(tab.id, tab.messages, {
    isCroppedNotice: isCroppedNoticeMessage,
    buildNotice: ({ hasMore, truncated }) => buildHistoryCroppedNotice(tab, { hasMore, truncated }),
    isProtected: keepProtected,
  })
  tab._historyExpanded = false
  if (!outcome.compacted) {
    syncHistoryTopNotice(tab)
    return false
  }
  tab.hasMoreHistory = outcome.hasMore
  tab._bufferTruncated = Boolean(elasticHistory.getState(tab.id)?.bufferTruncated)
  tab.messages.splice(0, tab.messages.length, ...outcome.messages)
  return true
}

async function loadOlderHistory(tab) {
  if (!tab || !tab.hasMoreHistory) return false
  if (tab.loadingMore || tab._loadingMessages) return false
  if (chunkedHistoryMount.hasPendingMount(tab)) return false
  if (Date.now() < (tab._loadOlderCooldownUntil || 0)) return false

  const currentMessages = Array.isArray(tab.messages) ? tab.messages : []
  const effectiveCurrent = currentMessages.filter(m => !isCroppedNoticeMessage(m))
  const pageSize = Math.max(1, Math.floor(Number(tab.pageSize || history.pageSize || MAX_MESSAGES)))

  if (effectiveCurrent.length >= MAX_EXPANDED_MESSAGES) {
    tab._bufferTruncated = true
    tab.hasMoreHistory = false
    syncHistoryTopNotice(tab)
    return false
  }

  const remainingRoom = Math.max(0, MAX_EXPANDED_MESSAGES - effectiveCurrent.length)
  const desiredCount = Math.min(pageSize, remainingRoom)
  if (desiredCount <= 0) return false

  tab.loadingMore = true
  syncHistoryTopNotice(tab)

  let olderMessages = []
  try {
    // 1. 优先从内存弹性缓冲池弹出（<1ms、零 IPC）
    olderMessages = elasticHistory.popOlderPage(tab.id, desiredCount)

    // 2. 缓冲池已空：按 LRU 淘汰兜底或后端磁盘分页拉取下一页
    if (!olderMessages.length) {
      const canFetchDisk = Boolean(
        (tab.cliSessionId || tab.filePath)
        && profile.ipc.getSession
        && (typeof profile.ipc.getSession === 'function' || window.electronAPI?.[profile.ipc.getSession]),
      )
      if (canFetchDisk) {
        const hasCacheEntry = elasticHistory.hasEntry(tab.id)
        const cacheState = elasticHistory.getState(tab.id)

        if (!hasCacheEntry && !tab._diskPaged) {
          // 非分页后端 LRU 淘汰后从磁盘重新水合并对齐前缀
          const res = await invoke('getSession', {
            sessionId: tab.sessionId || '',
            cliSessionId: tab.cliSessionId || '',
            filePath: tab.filePath || '',
            page: 0,
            pageSize,
          })
          const diskTruncated = Boolean(res?.meta?.truncated)
          if (diskTruncated) tab._diskTruncated = true
          if (res?.exists && Array.isArray(res.events) && res.events.length) {
            const diskMessages = sanitizePagedHistoryMessages(markMessagesFromHistory(history.eventsToMessages(res.events, {
              nextMsgId,
              toolMatchers: { isWriteTool, isEditTool, isBashTool, isReadTool },
              cwd: tab.cwd || '',
              paged: true,
            })))
            const merged = history.mergeOlder(effectiveCurrent, diskMessages)
            if (merged.status === 'prepended' && merged.prepend.length) {
              elasticHistory.stashTrimmedHead(tab.id, merged.prepend, { isCroppedNotice: isCroppedNoticeMessage })
              elasticHistory.updateDiskState(tab.id, { diskHasMore: false, diskTruncated, diskPageLoaded: 0 })
              olderMessages = elasticHistory.popOlderPage(tab.id, desiredCount)
            } else {
              elasticHistory.updateDiskState(tab.id, { diskHasMore: false, diskTruncated, diskPageLoaded: 0 })
            }
          } else {
            elasticHistory.updateDiskState(tab.id, { diskHasMore: false, diskTruncated, diskPageLoaded: 0 })
          }
        } else if (!hasCacheEntry || cacheState?.diskHasMore) {
          // 磁盘分页后端（Claude Code / Codex）：按页拉取，自动跳过连续空元数据页
          let cursorPage = hasCacheEntry
            ? (cacheState.diskPageLoaded + 1)
            : Math.max(1, Math.floor(effectiveCurrent.length / pageSize))
          let attempts = 0
          let fetched = []
          while (attempts < MAX_EMPTY_META_PAGE_SKIPS) {
            attempts += 1
            const res = await invoke('getSession', {
              sessionId: tab.sessionId || '',
              cliSessionId: tab.cliSessionId || '',
              filePath: tab.filePath || '',
              page: cursorPage,
              pageSize,
            })
            const diskHasMore = Boolean(res?.meta?.hasMore)
            const diskTruncated = Boolean(res?.meta?.truncated || tab._diskTruncated)
            if (diskTruncated) tab._diskTruncated = true
            elasticHistory.updateDiskState(tab.id, {
              diskHasMore,
              diskTruncated,
              diskPageLoaded: cursorPage,
            })
            tab.currentPage = cursorPage
            if (!res?.exists) {
              elasticHistory.updateDiskState(tab.id, {
                diskHasMore: false,
                diskTruncated,
                diskPageLoaded: cursorPage,
              })
              break
            }
            const rawEvents = Array.isArray(res.events) ? res.events : []
            if (rawEvents.length) {
              const converted = sanitizePagedHistoryMessages(markMessagesFromHistory(history.eventsToMessages(rawEvents, {
                nextMsgId,
                toolMatchers: { isWriteTool, isEditTool, isBashTool, isReadTool },
                cwd: tab.cwd || '',
                paged: true,
              })))
              if (converted.length) {
                fetched = converted
                break
              }
            }
            if (!diskHasMore) break
            cursorPage += 1
          }
          if (fetched.length > desiredCount) {
            const overflowHead = fetched.slice(0, -desiredCount)
            elasticHistory.stashTrimmedHead(tab.id, overflowHead, { isCroppedNotice: isCroppedNoticeMessage })
            olderMessages = fetched.slice(-desiredCount)
          } else {
            olderMessages = fetched
          }
        }
      }
    }

    ensureUniqueMessageIds(tab, olderMessages)

    const isActive = tab.id === activeChatId.value
    const scrollEl = isActive ? msgRefs[tab.id] : null
    const oldScrollHeight = scrollEl ? scrollEl.scrollHeight : 0
    const oldScrollTop = scrollEl ? scrollEl.scrollTop : 0

    const stateAfter = elasticHistory.getState(tab.id)
    if (stateAfter?.diskTruncated) tab._diskTruncated = true
    tab._bufferTruncated = Boolean(stateAfter?.bufferTruncated)
    const nextEffectiveCount = effectiveCurrent.length + olderMessages.length
    const stillHasMore = elasticHistory.hasMore(tab.id)
    const reachedDomCap = nextEffectiveCount >= MAX_EXPANDED_MESSAGES
    if (reachedDomCap && stillHasMore) {
      tab._bufferTruncated = true
    }
    tab.hasMoreHistory = !reachedDomCap && stillHasMore
    if (olderMessages.length > 0) {
      tab._historyExpanded = true
    }

    const nextNotice = buildHistoryCroppedNotice(tab, {
      hasMore: tab.hasMoreHistory,
      truncated: tab._diskTruncated || tab._bufferTruncated,
      loading: false,
    })
    const nextMessages = [
      ...(nextNotice ? [nextNotice] : []),
      ...olderMessages,
      ...effectiveCurrent,
    ]
    tab.messages.splice(0, tab.messages.length, ...nextMessages)

    if (isActive && scrollEl && olderMessages.length > 0) {
      await nextTick()
      if (activeChatId.value === tab.id && msgRefs[tab.id]) {
        const el = msgRefs[tab.id]
        const delta = Math.max(0, el.scrollHeight - oldScrollHeight)
        el.scrollTop = oldScrollTop + delta
        lastObservedScrollTopByChat.set(tab.id, el.scrollTop)
        syncLayout()
      }
    }
    return olderMessages.length > 0
  } catch (e) {
    console.warn(`[${profile.logTag}] loadOlderHistory failed:`, e?.message || e)
    return false
  } finally {
    tab.loadingMore = false
    tab._loadOlderCooldownUntil = Date.now() + LOAD_OLDER_COOLDOWN_MS
    syncHistoryTopNotice(tab)
  }
}

/**
 * 把更早的磁盘历史接到内存消息前面（只补前缀，不动内存里的消息；规则见
 * codebuddyHistoryHydration）。界面只留最近 MAX_MESSAGES 条，所以只接放得下的最后一段。
 */
function prependHistory(chat, older, cropped) {
  if (!older.length && !cropped) return
  const isActive = chat.id === activeChatId.value
  const scrollEl = isActive ? msgRefs[chat.id] : null
  const oldScrollHeight = scrollEl ? scrollEl.scrollHeight : 0
  const oldScrollTop = scrollEl ? scrollEl.scrollTop : 0
  const notice = cropped
    ? buildHistoryCroppedNotice(chat, {
        hasMore: chat.hasMoreHistory,
        truncated: chat._diskTruncated || chat._bufferTruncated,
      })
    : null
  chat.messages = history.composeWithPrefix({
    memory: chat.messages,
    older,
    notice,
    limit: notice ? (MAX_MESSAGES + 1) : MAX_MESSAGES,
  })
  if (!isActive) return
  nextTick(() => {
    if (!scrollEl || activeChatId.value !== chat.id) return
    // 视口停在原来在看的那条消息上：接上来的旧历史落在视口上方，不产生跳动
    scrollEl.scrollTop = oldScrollTop + (scrollEl.scrollHeight - oldScrollHeight)
    lastObservedScrollTopByChat.set(chat.id, scrollEl.scrollTop)
    syncLayout()
    resetScrollPrev()
  })
}

/**
 * 扫描 / 编排物化的会话懒加载：GET_SESSION → 归一事件 → UI messages。
 *
 * - 内存里还没有消息：整段采用磁盘（只留最近 MAX_MESSAGES 条，是尾部的话顶部给一条提示）。
 * - 内存里已经有消息（懒加载结果回来之前来了新消息）：只把更早的磁盘历史接到前面；
 *   会话在运行时以内存为准，等本轮结束（AGENT_DONE）再试。
 * - 加载失败不当成「已加载的空会话」：保持未加载、提示用户，切回这个会话 / 本轮结束时重试
 *   （上线前审查 P3-9）
 *
 * 进行期间 chat._loadingMessages = true：这个会话的消息流先被扣住
 * （见 history.createHeldStream），结果回来后按原顺序回放。
 */
/**
 * 历史水合指标同步：当 GET_SESSION 在主进程已归一出 meta.metricsSnapshot 时，在空闲会话上
 * 走本家 adapter.project 投影至 tab.metrics，使扫描恢复 / 重开目录的会话立刻呈现上下文容量环与末轮指标，
 * 不在渲染端解释任何原始 token 字段，也不覆盖运行中会话或已显式锁定的模型。
 */
function applyHydratedSessionMetrics(chat, snapshot) {
  if (!chat || !snapshot || typeof snapshot !== 'object') return
  if (chat.thinking || chat._awaitingDone) return
  const payload = {
    ...snapshot,
    sessionId: chat.sessionId || '',
    ...(chat.model ? { model: chat.model } : {}),
  }
  const { increment } = profile.metrics.adapter.project(payload)
  if (!Object.keys(increment).length) return
  applyMetricsToTab(chat, increment)
  if (!chat.model && snapshot.model && !profile.getModelRuntime && !chat._modelExplicit) {
    chat.model = snapshot.model
  }
  if (chat.id === activeChatId.value) {
    syncActiveMetricsFromTab(chat, {
      model: chat.model || chat.metrics?.model || '',
    })
  }
}

async function ensureSessionMessagesLoaded(chat) {
  if ((!chat?.cliSessionId && !chat?.filePath) || chat._messagesLoaded) return
  if (!profile.ipc.getSession || (typeof profile.ipc.getSession !== 'function' && !window.electronAPI?.[profile.ipc.getSession])) return
  if (chat._loadingMessages) return
  chat._loadingMessages = true
  try {
    const pageSize = Math.max(1, Math.floor(Number(chat.pageSize || history.pageSize || MAX_MESSAGES)))
    let page = 0
    let result = await invoke('getSession', {
      sessionId: chat.sessionId || '',
      cliSessionId: chat.cliSessionId || '',
      filePath: chat.filePath || '',
      page,
      pageSize,
    })
    // Claude 尾部若全为 progress / snapshot 元数据页，自动向更早页跳过最多 6 页
    let emptyMetaSkips = 0
    while (
      result?.exists
      && Array.isArray(result.events)
      && !result.events.length
      && result.meta?.hasMore
      && emptyMetaSkips < MAX_EMPTY_META_PAGE_SKIPS
    ) {
      emptyMetaSkips += 1
      page += 1
      result = await invoke('getSession', {
        sessionId: chat.sessionId || '',
        cliSessionId: chat.cliSessionId || '',
        filePath: chat.filePath || '',
        page,
        pageSize,
      })
    }
    if (!result?.exists || !Array.isArray(result.events) || !result.events.length) {
      // 文件暂未定位到 / 还没有事件都不能当成「已加载的空会话」，下次切回或收尾时重试
      return
    }
    const hydratedSize = Number(result.fileSize ?? result.size ?? result.meta?.fileSize ?? result.meta?.bytesScanned) || 0
    if (hydratedSize > 0 && hydratedSize > (Number(chat.fileSize) || 0)) {
      chat.fileSize = hydratedSize
    }
    let diskMessages = markMessagesFromHistory(history.eventsToMessages(result.events, {
      nextMsgId,
      toolMatchers: { isWriteTool, isEditTool, isBashTool, isReadTool },
      cwd: chat.cwd || '',
    }))
    // 转换后若仍全被过滤（例如全是不可见元数据）且磁盘仍有更早页，继续往前跳过
    while (!diskMessages.length && result.meta?.hasMore && emptyMetaSkips < MAX_EMPTY_META_PAGE_SKIPS) {
      emptyMetaSkips += 1
      page += 1
      const nextRes = await invoke('getSession', {
        sessionId: chat.sessionId || '',
        cliSessionId: chat.cliSessionId || '',
        filePath: chat.filePath || '',
        page,
        pageSize,
      })
      result = nextRes || result
      if (!nextRes?.exists || !Array.isArray(nextRes.events) || !nextRes.events.length) {
        if (!nextRes?.meta?.hasMore) break
        continue
      }
      diskMessages = sanitizePagedHistoryMessages(markMessagesFromHistory(history.eventsToMessages(nextRes.events, {
        nextMsgId,
        toolMatchers: { isWriteTool, isEditTool, isBashTool, isReadTool },
        cwd: chat.cwd || '',
        paged: true,
      })))
    }
    const diskHasMore = Boolean(result.meta?.hasMore)
    const diskTruncated = Boolean(result.meta?.truncated)
    const diskPageLoaded = Math.max(page, Math.floor(Number(result.meta?.page) || 0))
    chat._diskPaged = Boolean(result.meta?.paged || diskHasMore)
    chat._diskTruncated = diskTruncated
    chat.currentPage = diskPageLoaded
    chat.pageSize = pageSize

    const memory = Array.isArray(chat.messages) ? chat.messages : []
    if (!memory.length) {
      const stashed = elasticHistory.stashInitialTail(chat.id, diskMessages, {
        diskHasMore,
        diskTruncated,
        diskPageLoaded,
        isCroppedNotice: isCroppedNoticeMessage,
      })
      chat.hasMoreHistory = stashed.hasMore
      chat._bufferTruncated = Boolean(elasticHistory.getState(chat.id)?.bufferTruncated)
      chat._historyExpanded = false
      const notice = buildHistoryCroppedNotice(chat, {
        hasMore: stashed.hasMore,
        truncated: stashed.truncated,
      })
      const tailMessages = notice ? [notice, ...stashed.tail] : stashed.tail
      if (chat.id === activeChatId.value && tailMessages.length > CHUNKED_HISTORY_INITIAL_BATCH) {
        void chunkedHistoryMount.mountStaged(chat, tailMessages, {
          maxMessages: Math.max(MAX_MESSAGES + 1, tailMessages.length),
          initialBatch: CHUNKED_HISTORY_INITIAL_BATCH,
        })
      } else {
        chunkedHistoryMount.discardMount(chat)
        chat.messages = tailMessages
      }
      chat._messagesLoaded = true
      chat._historyLoadFailureNotified = false
      applyHydratedSessionMetrics(chat, result.meta?.metricsSnapshot)
      return
    }
    // 运行中：内存优先（historyHydrationAuthority），本轮结束后由 AGENT_DONE 补做
    if (!canHydrateChatFromDisk(chat, { hasIncomingDiskMessages: true })) return
    const merged = history.mergeOlder(memory, diskMessages)
    // 磁盘还没记到内存里的这些轮次：保持未加载，稍后再试
    if (merged.status === 'disk_behind') return
    chat._messagesLoaded = true
    chat._historyLoadFailureNotified = false
    const effectiveMemoryCount = memory.filter(m => !isCroppedNoticeMessage(m)).length
    const room = Math.max(0, MAX_MESSAGES - effectiveMemoryCount)
    const olderToShow = room > 0 ? merged.prepend.slice(-room) : []
    const olderToStash = room > 0
      ? merged.prepend.slice(0, Math.max(0, merged.prepend.length - room))
      : merged.prepend.slice()
    elasticHistory.stashInitialTail(chat.id, [], {
      diskHasMore,
      diskTruncated,
      diskPageLoaded,
      isCroppedNotice: isCroppedNoticeMessage,
    })
    if (olderToStash.length) {
      elasticHistory.stashTrimmedHead(chat.id, olderToStash, { isCroppedNotice: isCroppedNoticeMessage })
    }
    chat.hasMoreHistory = elasticHistory.hasMore(chat.id)
    chat._bufferTruncated = Boolean(elasticHistory.getState(chat.id)?.bufferTruncated)
    chat._historyExpanded = false
    prependHistory(chat, olderToShow, chat.hasMoreHistory || chat._diskTruncated || chat._bufferTruncated)
    applyHydratedSessionMetrics(chat, result.meta?.metricsSnapshot)
  } catch (e) {
    console.warn(`[${profile.logTag}] load scanned session failed:`, e?.message || e)
    // 请求发出后会话可能已被删除：结果不再属于任何可见会话，不弹无关错误
    if (!findChatBySessionKey(chat.sessionId)) return
    // 连续重试仍失败只提示首次；成功接上后会复位，下一次故障再提示
    if (chat._historyLoadFailureNotified) return
    chat._historyLoadFailureNotified = true
    // 此前直接置 _messagesLoaded = true：加载失败的会话在界面上就是一个空白会话，且不再重试
    ElMessage.warning({
      message: t(profile.i18n.historyLoadFailed, { name: chat.name || '', reason: String(e?.message || e) }),
      showClose: true,
      duration: 8000,
    })
  } finally {
    chat._loadingMessages = false
    heldStream.replay(chat)
  }
}

// ── 历史持久化 ──
const { saveHistory, flushOnUnload, loadHistory, getLastProjectCwd, setLastProjectCwd } = useHistory({
  projects, setProjects: v => { projects.value = v },
  getProjectCounter: () => projectCounter, setProjectCounter: v => { projectCounter = v },
  getChatCounter: () => chatCounter, setChatCounter: v => { chatCounter = v },
  getMsgId: () => msgId, setMsgId: v => { msgId = v },
  makeRestoredChat,
  filterMessage: history.filterMessages,
  // 会话列表没存上（磁盘满 / 目录无权限 / 文件被占用）：不说一声，重启后最近的会话
  // 丢了也无从察觉（上线前审查 E2）。连续失败只提示一次
  onPersistFailed: (error) => {
    ElMessage.warning({
      message: t(profile.i18n.persistFailed, { reason: String(error || 'unknown') }),
      duration: 6000,
    })
  },
})

// ── 侧栏子母关系：项目状态 + 同项目 localStorage 镜像双写 ──
// 关系仅描述视觉归属，不进入任何 CLI transcript，也不参与运行/恢复/删除协议。
function sessionHierarchyLocalStorage() {
  try { return window.localStorage || null } catch (_) { return null }
}

function readProjectSessionHierarchy(project) {
  if (!project) return sessionHierarchyModel.normalizeSessionHierarchy()
  const mirror = sessionHierarchyModel.readSessionHierarchyMirror(
    sessionHierarchyLocalStorage(),
    profile.agentKey,
    project.cwd || '',
  )
  return sessionHierarchyModel.reconcileSessionHierarchy(
    sessionHierarchyModel.mergeSessionHierarchyStates(project.sessionHierarchy, mirror),
    project.chats || [],
  )
}

const activeSessionHierarchy = computed(() => readProjectSessionHierarchy(activeProject.value))

function writeProjectSessionHierarchy(project, nextState, { save = true } = {}) {
  if (!project) return false
  const next = sessionHierarchyModel.reconcileSessionHierarchy(nextState, project.chats || [])
  const changed = sessionHierarchyModel.sessionHierarchyChanged(project.sessionHierarchy, next)
  project.sessionHierarchy = next
  sessionHierarchyModel.writeSessionHierarchyMirror(
    sessionHierarchyLocalStorage(),
    profile.agentKey,
    project.cwd || '',
    next,
  )
  if (save && changed) saveHistory({ immediate: true })
  return changed
}

function updateActiveSessionHierarchy(nextState) {
  writeProjectSessionHierarchy(activeProject.value, nextState)
}

// 扫描摘要或首轮运行补上 cliSessionId 时，立即把新别名写回同一关系条目。
watch(() => {
  const project = activeProject.value
  return [
    project?.id || '',
    project?.cwd || '',
    ...(project?.chats || []).map(chat => [
      chat.id, chat.sessionId, chat.chatKey, chat.cliSessionId, chat.filePath,
    ].map(value => String(value || '')).join('|')),
  ]
}, () => {
  const project = activeProject.value
  if (!project?.cwd) return
  const current = readProjectSessionHierarchy(project)
  writeProjectSessionHierarchy(project, current)
}, { immediate: true })

function autoAssignOrchestratedSessionParent(project, child, data) {
  const parentChatKey = String(data?.parentChatKey || '').trim()
  if (!project || !child || !parentChatKey) return
  const parentProvider = String(data?.parentProvider || '').trim().toLowerCase()
  const ownProviders = [profile.provider, profile.agentKey].map(value => String(value || '').toLowerCase())
  if (parentProvider && !ownProviders.includes(parentProvider)) return
  const parent = sessionHierarchyModel.findSessionByIdentity(project.chats || [], parentChatKey)
  if (!parent || sessionHierarchyModel.sameSessionIdentity(parent, child)) return
  const current = readProjectSessionHierarchy(project)
  const next = sessionHierarchyModel.setSessionParent(
    current,
    child,
    parent,
    project.chats || [],
    { automatic: true, expandParent: false },
  )
  if (sessionHierarchyModel.sessionHierarchyChanged(current, next)) {
    writeProjectSessionHierarchy(project, next)
  }
}

const confirmDialogRef = ref(null)
let scrollThrottleTimer = null
let wheelThrottleTimer = null

// Tab management
const { sidebarOpen: tabsSidebarOpen } = useTabs({
  tabs: computed(() => activeProject.value?.chats || []),
  activeId: activeChatId, inputEl, confirmDialogRef,
  saveHistory, scrollBottom: smartScrollBottom, setupHistoryTopObserver: () => {},
  getLastProjectCwd, nextTabId,
})

// 专注分栏（内容优先）：host 经 surfaceState 下发 focusSplit / sidebarMode：
// - 分屏始终默认收起；手动展开仅开启当次浮层抽屉，不写持久化布局
// - 单屏沿用 sidebarMode；手动展开写回 auto，避免历史 expanded 锁死分屏收起
// - 无 host（legacy 路由）回退 useTabs 本地 sidebarOpen
const hostSidebarMode = computed(() => {
  const mode = codehubSurfaceState?.value?.sidebarMode
  return mode === 'collapsed' || mode === 'expanded' ? mode : 'auto'
})
const sidebarPreferenceOverride = ref(null)
watch(hostSidebarMode, () => { sidebarPreferenceOverride.value = null })
const effectiveSidebarMode = computed(() => sidebarPreferenceOverride.value ?? hostSidebarMode.value)
const focusSplitNarrow = computed(() => codehubSurfaceState?.value?.focusSplit === true)
const splitSidebarDrawerOpen = ref(false)
watch(focusSplitNarrow, () => {
  splitSidebarDrawerOpen.value = false
  sidebarPreferenceOverride.value = null
})
// 单屏模式（含单组 / 最大化 / 窄屏 parked）：主内容与输入区铺满可用宽度；
// 分屏模式仍沿用 900px 居中列，避免宽窗口下两侧出现巨大空白。
const singlePaneWide = computed(() => codehubSurfaceState?.value?.singlePane === true)
const sidebarOpen = computed({
  get() {
    if (!codehubSurfaceState) return tabsSidebarOpen.value
    if (focusSplitNarrow.value) return splitSidebarDrawerOpen.value
    const mode = effectiveSidebarMode.value
    if (mode === 'collapsed') return false
    if (mode === 'expanded') return true
    return !focusSplitNarrow.value
  },
  set(open) {
    tabsSidebarOpen.value = open
    if (focusSplitNarrow.value) {
      splitSidebarDrawerOpen.value = Boolean(open)
      return
    }
    const nextMode = open ? 'auto' : 'collapsed'
    sidebarPreferenceOverride.value = nextMode
    markAgentSidebarHealDone()
    if (typeof codehubSetAgentSidebarMode === 'function') codehubSetAgentSidebarMode(nextMode)
  },
})

function closeSplitSidebarDrawer() {
  if (focusSplitNarrow.value && splitSidebarDrawerOpen.value) splitSidebarDrawerOpen.value = false
}

// 一次性自愈旧版（<=1.5.5）分栏手动收起写入的持久化 'collapsed' 锁死态
const AGENT_SIDEBAR_HEAL_KEY = 'mc_agent_fullscreen_sidebar_healed_v158'
function markAgentSidebarHealDone() {
  try {
    if (typeof localStorage !== 'undefined' && !localStorage.getItem(AGENT_SIDEBAR_HEAL_KEY)) {
      localStorage.setItem(AGENT_SIDEBAR_HEAL_KEY, '1')
    }
  } catch (_) { /* ignore storage errors in SSR/Node tests */ }
}
function healLegacyCollapsedAgentSidebar() {
  if (!codehubSurfaceState || typeof codehubSetAgentSidebarMode !== 'function') return
  try {
    if (typeof localStorage === 'undefined') return
    if (localStorage.getItem(AGENT_SIDEBAR_HEAL_KEY)) return
    if (hostSidebarMode.value === 'collapsed') {
      localStorage.setItem(AGENT_SIDEBAR_HEAL_KEY, '1')
      sidebarPreferenceOverride.value = 'auto'
      codehubSetAgentSidebarMode('auto')
    }
  } catch (_) { /* ignore storage errors in SSR/Node tests */ }
}
watch(hostSidebarMode, () => { healLegacyCollapsedAgentSidebar() }, { immediate: true })

// Stream handler
const codehubHasNotification = inject('codehubHasNotification', null)
const codehubHasRunning = inject('codehubHasRunning', null)
const drainPendingOrchestrateEnsures = inject('codehubDrainPendingOrchestrateEnsures', null)
// embedded（CodeHub 统一宿主）下由 codeHub/index.vue 唯一汇总全部项目与全部 Provider 的
// runningCount / hasDoneNotification，单家面板实例不得直接覆写全局布尔 ref；仅非嵌入独立挂载时回退写。
if (!embedded) {
  watch(
    () => projectTabSummaries.value.some(tp => tp.hasDoneNotification),
    (has) => {
      if (codehubHasNotification) codehubHasNotification.value = has
    },
    { immediate: true }
  )
  watch(
    () => projectTabSummaries.value.some(tp => tp.runningCount > 0),
    (has) => {
      if (codehubHasRunning) codehubHasRunning.value = has
    },
    { immediate: true }
  )
}

const {
  onAgentMessage,
  onAgentDone,
  onAgentPermission: rawOnAgentPermission = () => false,
  flushTabStream = () => {},
  flushAllStreams = () => {},
  dispose: disposeAgentStream,
} = useAgentStream({
  tabs: computed(() => {
    const p = activeProject.value
    return p ? (p.chats || []) : []
  }),
  projects,
  getActiveProjectId: () => activeProjectId.value,
  getActiveChatId: () => activeChatId.value,
  isPanelActive,
  onBackgroundTaskDone() {
    if (!embedded && codehubHasNotification) codehubHasNotification.value = true
  },
  scrollBottom: smartScrollToBottom, saveHistory, nextMsgId,
  // 错误气泡的兜底文案跟随界面语言（D11）
  errorText: () => t(profile.i18n.execError),
  // 出错卡片是鉴权失败时的标题（只有带出错卡片的协议会用到）
  authFailureLabel: () => t('agent.authFailureCardLabel'),
  isWriteTool, isEditTool, isBashTool, isReadTool, inferToolFailureFromText, createToolMessage,
  onNewMessage: () => {},
  trimMessages,
  trimMessagesOnStream: trimMessagesIfHighWater,
})
function resolveSessionOwnership(sessionKey = '') {
  if (!sessionKey) return { ownerProject: null, ownerTab: null, isBackgroundSession: !isPanelActive.value }
  const match = findChatBySessionId({
    sessionId: sessionKey,
    projects: projects.value,
    tabs: activeProject.value?.chats || [],
  })
  const ownerProject = match?.ownerProject || null
  const ownerTab = match?.tab || null
  const isBackgroundSession = !isPanelActive.value
    || (ownerProject ? ownerProject.id !== activeProjectId.value : false)
    || (ownerTab ? activeChatId.value !== ownerTab.id : activeTab.value?.sessionId !== sessionKey)
  return { ownerProject, ownerTab, isBackgroundSession }
}

function jumpToLocalOwnedSession(ownerProject, ownerTab) {
  if (ownerProject && activeProjectId.value !== ownerProject.id) {
    switchProject(ownerProject.id, ownerTab || null)
  } else if (ownerTab) {
    switchChat(ownerTab.id)
  }
}

function onAgentPermission(payload = {}) {
  const applied = rawOnAgentPermission(payload)
  const isDuplicate = Boolean(typeof applied === 'object' && applied?._duplicatePermissionDelivery)
  if (applied && !payload?.expired) {
    if (payload?.msg?.expired || isDuplicate) return applied
    const targetSessionId = payload?.sessionId || ''
    const { ownerProject, ownerTab, isBackgroundSession } = resolveSessionOwnership(targetSessionId)
    const msgObj = payload?.msg && typeof payload.msg === 'object' ? payload.msg : {}
    const inputObj = (msgObj.input && typeof msgObj.input === 'object' ? msgObj.input : null)
      || (payload?.input && typeof payload.input === 'object' ? payload.input : {})
    const requestId = payload?.requestId || msgObj.id || msgObj.request_id || msgObj.requestId || msgObj._requestId || ''
    const toolName = payload?.toolName || payload?.title || msgObj.tool_name || msgObj.tool
      || (typeof applied === 'object' ? applied?.toolName : '') || ''
    const summaryText = formatPermissionSummary({
      toolName,
      bashCmd: inputObj.command || inputObj.cmd || '',
      filePath: inputObj.path || inputObj.file_path || inputObj.filename || '',
      description: payload?.description || msgObj.description || '',
      isZh: !String(locale?.value || 'zh').toLowerCase().startsWith('en'),
    })
    void playAskSound({ isBackgroundSession })
    sendAgentDesktopNotification({
      kind: 'ask',
      subKind: 'permission',
      agentTitle: profile.title,
      cwd: ownerProject?.cwd || ownerTab?.cwd || '',
      projectName: ownerProject?.name || '',
      sessionTitle: ownerTab?.title || ownerTab?.name || '',
      statusLabel: t('settings.desktopNotifyStatusPermission'),
      summaryText,
      bodyText: t('settings.desktopNotifyPendingApproval'),
      agentKey: profile.agentKey,
      projectId: ownerProject?.id || '',
      chatId: ownerTab?.id || '',
      chatKey: targetSessionId,
      requestId,
      isBackgroundSession,
      onJump: () => jumpToLocalOwnedSession(ownerProject, ownerTab),
    })
  }
  return applied
}

const firstAwaitingAssistant = ref(false)
watch(() => [activeTab.value?.thinking, activeTab.value?.messages?.length], () => {
  const tab = activeTab.value
  const msgs = tab?.messages || []
  firstAwaitingAssistant.value = Boolean(tab?.thinking && !msgs.length)
})

// Scroll event handlers
function onMessagesScroll(e) {
  const el = e?.target
  if (!el || el.clientHeight <= 0 || el.scrollHeight <= 0) return
  const tab = activeTab.value
  if (tab) {
    const prevTop = lastObservedScrollTopByChat.get(tab.id)
    const curTop = el.scrollTop
    lastObservedScrollTopByChat.set(tab.id, curTop)
    if (
      typeof prevTop === 'number'
      && curTop < prevTop
      && curTop <= 72
      && tab.hasMoreHistory
    ) {
      void loadOlderHistory(tab)
    }
  }
  if (scrollThrottleTimer) return
  scrollThrottleTimer = setTimeout(() => {
    scrollThrottleTimer = null
    onScrollHook()
    const activeEl = activeChatId.value ? msgRefs[activeChatId.value] : null
    if (activeChatId.value && activeEl && activeEl.clientHeight > 0) {
      saveChatScroll(activeChatId.value)
      updateScrollPrevFromScroll(activeEl)
    }
  }, 50)
  onScrollHook()
  if (activeChatId.value && el.clientHeight > 0) {
    saveChatScroll(activeChatId.value)
  }
  updateScrollPrevFromScroll(el)
}

function onMessagesWheel(e) {
  const tab = activeTab.value
  const el = activeMsgContainer.value || e?.currentTarget
  if (tab && el && e && e.deltaY < -4 && el.scrollTop <= 16 && tab.hasMoreHistory) {
    void loadOlderHistory(tab)
  }
  if (wheelThrottleTimer) return
  wheelThrottleTimer = setTimeout(() => { wheelThrottleTimer = null }, 50)
  onScrollHook()
}

function updateScrollPrevFromScroll(el) {
  const tab = activeTab.value
  if (!tab) return
  const msgEls = el.querySelectorAll('.msg-row.user')
  const scrollTop = el.scrollTop
  let ci = -1
  for (let i = 0; i < msgEls.length; i++) { if (msgEls[i].offsetTop >= scrollTop - 20) { ci = i; break } }
  if (ci < 0) ci = Math.max(0, msgEls.length - 1)
  scrollPrevCurrentId = msgEls[ci]?.dataset.msgId || null
}

function updateScrollPrevBtn() {
  const tab = activeTab.value
  if (!tab) { showScrollPrevBtn.value = false; scrollPrevCurrentId = null; return }
  const userCount = countVisibleUserMessages(tab.messages)
  if (userCount <= 1) { showScrollPrevBtn.value = false; scrollPrevCurrentId = null; return }
  showScrollPrevBtn.value = true
}

function resetScrollPrev() { scrollPrevCurrentId = null; showScrollPrevBtn.value = false }

function handleScrollBottom() {
  const tab = activeTab.value
  if (tab && tab._historyExpanded) {
    compactTabHistoryToBase(tab)
    nextTick(() => {
      smartScrollBottom(null, true)
      resetScrollPrev()
    })
    return
  }
  smartScrollBottom(null, true)
  resetScrollPrev()
}
function handleScrollPrev() {
  const el = activeMsgContainer.value
  if (!el) return
  const msgEls = el.querySelectorAll('.msg-row.user')
  if (msgEls.length <= 1) return
  const scrollTop = el.scrollTop
  let currentIndex = -1
  for (let i = 0; i < msgEls.length; i++) {
    if (msgEls[i].offsetTop >= scrollTop - 20) {
      currentIndex = i
      break
    }
  }
  if (currentIndex < 0) currentIndex = Math.max(0, msgEls.length - 1)
  doScrollPrev(el, currentIndex)
}

function doScrollPrev(el, fallbackIndex = -1) {
  const msgEls = el.querySelectorAll('.msg-row.user')
  if (msgEls.length <= 1) return
  let currentIndex = fallbackIndex >= 0 ? fallbackIndex : -1
  if (currentIndex < 0 && scrollPrevCurrentId) {
    for (let i = 0; i < msgEls.length; i++) {
      if (msgEls[i].dataset.msgId === scrollPrevCurrentId) {
        currentIndex = i
        break
      }
    }
  }
  if (currentIndex < 0) currentIndex = Math.max(0, msgEls.length - 1)
  const targetIdx = Math.max(0, currentIndex - 1)
  const targetEl = msgEls[targetIdx]
  if (!targetEl) return
  scrollPrevCurrentId = targetEl.dataset.msgId
  targetEl.scrollIntoView({ behavior: 'auto', block: 'start' })
  showScrollPrevBtn.value = targetIdx > 0
}

// Project management
function reusableEmptyActiveProject() {
  const project = activeProject.value
  if (!project || project.cwd || project.cwdLocked || (project.chats || []).length) return null
  return project
}

function newProject() {
  // 面板初始化已建空项目时，CodeHub pendingCreate 就绪回调会再请求一次创建。
  // 复用同一个完全空的占位，避免真实项目选定目录后留下另一张「未选择文件夹」tab。
  const reusable = reusableEmptyActiveProject()
  if (reusable) {
    activeProjectId.value = reusable.id
    activeChatId.value = null
    inputText.value = ''
    pendingImages.value = []
    saveHistory()
    nextTick(() => focusChatInput())
    return
  }
  const id = nextProjectId()
  projects.value.push({ id, name: t('agent.newProject'), cwd: '', cwdLocked: false, chats: [] })
  activeProjectId.value = id
  activeChatId.value = null
  inputText.value = ''
  pendingImages.value = []
  saveHistory()
  nextTick(() => focusChatInput())
}

// 根据首页/外部跳转指定的会话标识查找目标会话
function findPreferredChat(chats, preferred) {
  if (!preferred || !chats?.length) return null
  const { chatId, id, sessionId, chatKeyTail, title } = preferred
  if (sessionId) {
    const bySession = chats.find(c => c.cliSessionId === sessionId || c.sessionId === sessionId)
    if (bySession) return bySession
  }
  if (chatKeyTail) {
    const tailLower = String(chatKeyTail).trim().toLowerCase()
    if (tailLower.length >= 6) {
      const byTail = chats.find(c => {
        const sid = String(c.sessionId || '').toLowerCase()
        const cid = String(c.cliSessionId || '').toLowerCase()
        return sid === tailLower || sid.endsWith(tailLower) || cid === tailLower || cid.endsWith(tailLower)
      })
      if (byTail) return byTail
    }
  }
  const targetChatId = chatId != null && chatId !== '' ? chatId : id
  if (targetChatId != null && targetChatId !== '') {
    const byId = chats.find(c => String(c.id) === String(targetChatId))
    if (byId) return byId
  }
  if (title) {
    const titleLower = String(title).trim().toLowerCase()
    if (titleLower) {
      const byTitle = chats.find(c => String(c.title || c.name || '').trim().toLowerCase() === titleLower)
      if (byTitle) return byTitle
    }
  }
  return null
}

function switchProject(id, preferredChat = null) {
  if (activeChatId.value) saveChatScroll(activeChatId.value)
  closeSplitSidebarDrawer()
  if (activeProjectId.value && activeProjectId.value !== id && voiceDictation.isListening.value) {
    voiceDictation.flushAndStopOnScopeChange()
  }
  activeProjectId.value = id
  const p = activeProject.value
  const clearedDone = Boolean(p?.hasDoneNotification)
  if (p) p.hasDoneNotification = false
  if (clearedDone) saveHistory()
  const preferred = findPreferredChat(p?.chats, preferredChat)
  if (preferred) {
    switchChat(preferred.id)
  } else {
    const running = (p?.chats || []).find(c => c.thinking) || null
    const lastViewed = (p?.chats || []).find(c => c.id === p?._lastViewedChatId) || null
    const targetId = lastViewed?.id || running?.id || getLatestChatId(p?.chats || [])
    if (targetId) switchChat(targetId)
    else {
      if (activeChatId.value) {
        const prevChat = findChatById(activeChatId.value)
        if (prevChat && getSavedChatScroll(prevChat.id)?.atBottom !== false) {
          if (prevChat._historyExpanded) compactTabHistoryToBase(prevChat)
        }
      }
      activeChatId.value = null
    }
  }
  if (p?.cwdLocked && p?.cwd && !p.chats?.length) {
    void refreshProjectSessionsInBackground(p)
  }
}

async function requestDeleteProject(project) {
  if (!project) return
  const full = projects.value.find(p => p.id === project.id)
  if (!full) return
  const hasRunning = (full.chats || []).some(c => c.thinking)
  if (hasRunning) {
    const ok = await confirmDialogRef.value?.open({
      message: t('agent.closeProjectTab'),
    })
    if (!ok) return
  }
  const idx = projects.value.findIndex(p => p.id === project.id)
  if (idx < 0) return
  for (const c of full.chats || []) {
    chunkedHistoryMount.discardMount(c)
    elasticHistory.clear(c.id)
    lastObservedScrollTopByChat.delete(c.id)
    releaseTabAttachmentMemory(c.id)
    invoke('agentAbort', c.sessionId)
  }
  projects.value.splice(idx, 1)
  if (activeProjectId.value === project.id) {
    activeProjectId.value = projects.value[Math.max(0, idx - 1)]?.id || null
    const p = activeProject.value
    activeChatId.value = getLatestChatId(p?.chats || [])
  }
  saveHistory()
}

function closeAllProjects() {
  for (const p of projects.value) {
    for (const c of p.chats || []) {
      chunkedHistoryMount.discardMount(c)
      invoke('agentAbort', c.sessionId)
    }
  }
  elasticHistory.clearAll()
  lastObservedScrollTopByChat.clear()
  clearAllPendingImageScopes()
  sideAskComposerRef.value?.clearAllScopes?.()
  projects.value = []
  activeProjectId.value = null
  activeChatId.value = null
  saveHistory()
}

function reorderProjects({ fromIndex, toIndex }) {
  if (fromIndex < 0 || toIndex < 0 || fromIndex >= projects.value.length || toIndex >= projects.value.length) return
  if (fromIndex === toIndex) return
  const item = projects.value.splice(fromIndex, 1)[0]
  projects.value.splice(toIndex, 0, item)
  saveHistory()
}

function switchChat(id) {
  closeSplitSidebarDrawer()
  if (activeChatId.value && activeChatId.value !== id && voiceDictation.isListening.value) {
    voiceDictation.flushAndStopOnScopeChange()
  }
  if (activeChatId.value) {
    const isSameChatHidden = activeChatId.value === id && (!msgRefs[id] || msgRefs[id].clientHeight <= 0)
    if (!isSameChatHidden) {
      saveChatScroll(activeChatId.value)
    }
    if (activeChatId.value !== id) {
      const prevChat = findChatById(activeChatId.value)
      if (prevChat) {
        chunkedHistoryMount.pauseMount(prevChat)
        const prevSavedScroll = getSavedChatScroll(prevChat.id)
        if (prevSavedScroll?.atBottom !== false) {
          if (prevChat._historyExpanded) compactTabHistoryToBase(prevChat)
        }
      }
    }
  }
  activeChatId.value = id
  const proj = activeProject.value
  if (proj) proj._lastViewedChatId = id
  const chat = proj?.chats?.find(c => c.id === id) || null
  if (chat) {
    flushTabStream(chat)
    const hasLiveProtected = (chat.thinking || chat._awaitingDone)
      && (chat.messages || []).some(m => isProtectedRuntimeMessage(m, chat.currentAssistantId))
    if (hasLiveProtected) trimMessagesIfHighWater(chat)
    else trimMessages(chat)
  }
  resetScrollPrev()
  syncMetricsTimerForActiveTab()
  // 扫描恢复的会话：磁盘懒加载（GET_SESSION → 归一事件映射）
  if ((chat?.cliSessionId || chat?.filePath) && !chat._messagesLoaded) {
    if (!(chat.messages || []).length) {
      const chatId = id
      void ensureSessionMessagesLoaded(chat).finally(() => {
        requestAnimationFrame(() => {
          // 懒加载期间用户可能已经切走：不把容器 / 滚动 / 焦点抢回这个会话
          if (activeChatId.value !== chatId) return
          activeMsgContainer.value = msgRefs[chatId] || null
          restoreChatScroll(chatId)
          smartScrollBottom(chatId)
          focusChatInput()
        })
      })
      return
    }
    // 已有消息但历史还没接上（懒加载结果回来前会话已经在运行）：会话空闲的话现在补做
    void ensureSessionMessagesLoaded(chat)
  }
  if (chat && chunkedHistoryMount.hasPendingMount(chat)) {
    void chunkedHistoryMount.resumeMount(chat)
  }
  requestAnimationFrame(() => {
    activeMsgContainer.value = msgRefs[id] || null
    restoreChatScroll(id)
    focusChatInput()
  })
}

function newChat() {
  closeSplitSidebarDrawer()
  if (newChatLock) return
  if (!activeProject.value?.cwdLocked) return
  if (voiceDictation.isListening.value) {
    voiceDictation.flushAndStopOnScopeChange()
  }
  newChatLock = true
  try {
    const chat = createNewChat()
    activeProject.value.chats.unshift(chat)
    activeChatId.value = chat.id
    saveHistory()
    requestAnimationFrame(() => { focusChatInput(); smartScrollBottom(); resetScrollPrev() })
  } finally {
    setTimeout(() => { newChatLock = false }, 300)
  }
}

async function requestDeleteChat(chat) {
  if (!chat) return
  // 有 CLI 会话 id 就会连磁盘上的会话记录一起删（路径没定位到时主进程按 id 找），
  // 所以确认文案看的是「有没有绑定」，不只是 filePath
  const ok = await confirmDialogRef.value?.open(chat.filePath || chat.cliSessionId
    ? {
        message: t(profile.i18n.deleteConfirm),
        okText: t('common.delete'),
        cancelText: t('common.cancel'),
      }
    : { message: t('agent.confirmDeleteChat') })
  if (!ok) return
  chunkedHistoryMount.discardMount(chat)
  invoke('agentAbort', chat.sessionId)
  // 删除磁盘 transcript + registry 记录，防止刷新时重新出现
  const deleteResult = await invoke('deleteSession', {
    chatKey: chat.sessionId,
    filePath: chat.filePath || '',
    cliSessionId: chat.cliSessionId || '',
  }) || {}
  // 主进程给了原因的失败（文件被占用 / 路径不在会话目录内 / 抛错）：如实提示并保留侧栏条目。
  // 此前返回值不检查、条目直接移除——磁盘记录还在，下次扫描又「复活」
  //（上线前审查 P3-8）。不带原因的 ok:false = 本来就没有可删的记录（从未发过消息的新会话），照常移除
  if (deleteResult.ok === false && deleteResult.error) {
    ElMessage.error(t(profile.i18n.deleteFailed, { reason: String(deleteResult.error) }))
    return
  }
  const p = activeProject.value
  if (!p) return
  const idx = p.chats.findIndex(c => c.id === chat.id)
  if (idx < 0) return
  p.chats.splice(idx, 1)
  const nextHierarchy = sessionHierarchyModel.removeSessionFromHierarchy(
    readProjectSessionHierarchy(p),
    chat,
    p.chats,
  )
  writeProjectSessionHierarchy(p, nextHierarchy, { save: false })
  clearChatScroll(chat.id)
  elasticHistory.clear(chat.id)
  lastObservedScrollTopByChat.delete(chat.id)
  releaseTabAttachmentMemory(chat.id)
  if (activeChatId.value === chat.id) {
    const nextId = p.chats[idx]?.id || p.chats[idx - 1]?.id || null
    if (nextId) switchChat(nextId)
    else {
      activeChatId.value = null
      newChat()
    }
  }
  await saveHistory({ immediate: true, force: true })
}

async function handleRenameChat(session, newName) {
  const p = activeProject.value
  if (!p) return
  const chat = p.chats.find(c => c.id === session.id)
  if (!chat) return
  // 已绑定 CLI 会话：SQLite/registry 权威层改名（扫描恢复后仍保留）
  if (chat.cliSessionId && profile.ipc.renameSession && (typeof profile.ipc.renameSession === 'function' || window.electronAPI?.[profile.ipc.renameSession])) {
    try {
      const result = await invoke('renameSession', {
        sessionId: chat.cliSessionId,
        title: newName,
      })
      if (!result?.success) {
        ElMessage.error(result?.error || t('agent.renameFailed'))
        return
      }
    } catch (e) {
      ElMessage.error(e?.message || t('agent.renameFailed'))
      return
    }
  } else if (chat.sessionId && typeof window.electronAPI?.setSessionTitle === 'function') {
    // 未声明 renameSession 的 provider（如 Antigravity）或草稿态会话：用户级标题直写 SQLite，
    // 绝不污染官方目录，且首轮拿到 cliSessionId 后在主进程自动绑定不丢用户标题。
    try {
      await window.electronAPI.setSessionTitle({
        chatKey: chat.sessionId,
        title: newName,
        agent: profile.provider,
        projectId: String(p.id || ''),
        cwd: String(p.cwd || chat.cwd || ''),
        cliSessionId: String(chat.cliSessionId || ''),
        filePath: String(chat.filePath || ''),
      })
    } catch (_) { /* SQLite 暂不可用时仍保留面板内存与持久化改名 */ }
  }
  chat.name = newName
  chat._userRenamed = true
  chat.titleSource = 'user'
  saveHistory({ immediate: true })
}

function selectDir(project) {
  const p = project || activeProject.value
  if (!p) return
  const id = p.id
  Promise.resolve(invoke('selectDirectory', profile.selectDirectoryArgs)).then(async dir => {
    if (!dir) return
    const proj = projects.value.find(pp => pp.id === id)
    if (!proj) return
    proj.cwd = dir
    proj.cwdLocked = true
    setLastProjectCwd(dir)
    if (!(proj.chats?.length)) sidebarLoading.value = true
    try {
      await loadProjectChatsFromScan(proj, dir)
    } finally {
      sidebarLoading.value = false
    }
    saveHistory()
  })
}

function openCwd(cwd) {
  const target = typeof cwd === 'string' && cwd ? cwd : (activeProject.value?.cwd || '')
  if (target) window.electronAPI?.openFolder?.(target)
}

async function addProjectDirectory() {
  const hooks = profile.projectSettingsHooks
  if (!hooks?.add) return
  try {
    await hooks.add(buildProfileCtx())
  } catch (_) {}
  saveHistory()
}

async function removeProjectDirectory(index) {
  const hooks = profile.projectSettingsHooks
  if (!hooks?.remove) return
  try {
    await hooks.remove(buildProfileCtx(), index)
  } catch (_) {}
  saveHistory()
}

function openSettings() {
  if (embedded) {
    // 从哪一家的输入框点进来，就打开哪一家的设置页（设置页的标签键与 profile.agentKey 相同）。
    openSharedSettings?.(profile.agentKey)
  } else {
    apiSettingRef.value?.openSettings?.()
  }
}
function dismissTabSystemMessage(targetMsg) {
  if (!targetMsg || typeof targetMsg !== 'object') return false
  const targetId = targetMsg.id
  const candidateChats = []
  if (activeTab.value) candidateChats.push(activeTab.value)
  for (const project of projects.value) {
    for (const chat of project?.chats || []) {
      if (chat && chat !== activeTab.value) candidateChats.push(chat)
    }
  }
  for (const chat of candidateChats) {
    if (!Array.isArray(chat.messages)) continue
    const idx = chat.messages.findIndex(m => m === targetMsg || (targetId != null && m?.id === targetId))
    if (idx >= 0) {
      chat.messages.splice(idx, 1)
      saveHistory()
      return true
    }
  }
  return false
}
// 对话里的系统消息可以带一个入口（msg._action）；处理函数由共用壳提供，消息卡片按需注入。
provide('agentMessageAction', action => {
  if (action === 'settings') openSettings()
})
provide('agentMessageDismiss', msg => {
  dismissTabSystemMessage(msg)
})
provide('agentLoadOlderHistory', () => {
  if (activeTab.value) void loadOlderHistory(activeTab.value)
})

/** 当前会话实际在用的渠道与型号：渠道、地址取自当前配置；会话自己固定了型号时，型号以会话为准。 */
function providerRuntimeKey(defaults, tab) {
  const value = defaults || {}
  const model = tab && tab._modelExplicit ? tab.model : value.model
  return [value.providerId, value.baseUrl, model].map(item => String(item ?? '').trim()).join('\u0001')
}

/** 幂等清除会话内残留的「API Key 无效或没有权限」系统提示（兼容 _authFailure 与旧落盘条目）。 */
function clearTabAuthFailureHints(tab, { save = false } = {}) {
  if (!Array.isArray(tab?.messages) || !tab.messages.length) return false
  const authHintText = typeof t === 'function' ? t('agent.authFailureHint') : ''
  let removed = false
  for (let i = tab.messages.length - 1; i >= 0; i -= 1) {
    const m = tab.messages[i]
    if (
      m?.role === 'system'
      && (m._authFailure === true || (m._action === 'settings' && authHintText && m.text === authHintText))
    ) {
      tab.messages.splice(i, 1)
      removed = true
    }
  }
  if (removed && save) saveHistory()
  return removed
}

async function handleProviderActivated() {
  // 设置页的每次保存都会走到这里（添加、复制、删除、启用、编辑）。只有当前会话实际使用的
  // 渠道或型号变了才提示；无关渠道的增删、只改名字备注、重读后配置没变，都不提示。
  const tab = activeTab.value
  const before = providerRuntimeKey(providerDefaults.value, tab)
  await loadModelDefaults()
  // 设置页可能刚登录成功：登录态重新读一次（不在账号模式时这一步只把状态清空）
  const clearAllAuthHints = ({ save = false } = {}) => {
    let anyRemoved = false
    if (tab && clearTabAuthFailureHints(tab)) anyRemoved = true
    for (const project of projects.value) {
      for (const chat of project?.chats || []) {
        if (clearTabAuthFailureHints(chat)) anyRemoved = true
      }
    }
    if (anyRemoved && save) saveHistory()
  }
  void loadAccountLoginState({ force: true })?.then?.(() => {
    if (providerDefaults.value.authMode === 'account' && typeof accountLoginState !== 'undefined' && accountLoginState.value === 'loggedIn') {
      clearAllAuthHints({ save: true })
    }
  })
  showSendConfigurationHint.value = false
  const nextModel = String(defaultModel.value || '').trim()
  // 默认选择只传播到空闲且未由用户显式固定的字段；ACP 运行时通知仍会如实更新会话镜像。
  for (const project of projects.value) {
    for (const chat of project?.chats || []) {
      applyCliAgentDefaultSelections(chat, {
        ...providerDefaults.value,
        model: nextModel,
      }, {
        sessionModel: Boolean(profile.capabilities.sessionModel),
        locked: runtime.isTurnLocked(chat),
        clearModelWhenEmpty: true,
      })
    }
  }
  if (providerDefaults.value.authMode !== 'account' && channelConfigured.value) {
    clearAllAuthHints()
  }
  // 没有带 Key 的可用渠道时不提“已切换 API 配置…继续使用新模型”：状态区已常驻“尚未配置可用的
  // API Key 渠道”，两行会互相矛盾。
  const changed = providerRuntimeKey(providerDefaults.value, tab) !== before
  if (tab && channelConfigured.value && changed) {
    pushTabMessage(tab, { id: nextMsgId(), role: 'system', text: t('agent.switchedApi') })
    smartScrollToBottom(tab.id)
  }
  if (typeof refreshSessionControls === 'function') refreshSessionControls()
  if (typeof resetQuotaOnProviderChange === 'function') resetQuotaOnProviderChange()
  if (typeof refreshActiveSessionInstructionState === 'function') void refreshActiveSessionInstructionState()
  if (typeof refreshThinkingState === 'function') void refreshThinkingState()
  if (typeof refreshPanelCapabilities === 'function') void refreshPanelCapabilities()
  if (typeof slashProbedKeys !== 'undefined' && typeof slashProbedKeys?.clear === 'function') slashProbedKeys.clear()
  if (typeof loadPanelSlashCommands === 'function') void loadPanelSlashCommands()
  if (typeof runFirstUseCheck === 'function') void runFirstUseCheck()
  saveHistory()
}

function onMindCraftProviderActivated(event) {
  if (event?.detail?.agentType !== profile.provider) return
  void handleProviderActivated()
}

// ── 会话扫描恢复 ──

function _normCwd(s) {
  // 首尾空白先去掉（独立验收 R5）：编排传来的 cwd 带一个首/尾空格时，否则对不上任何项目
  return String(s || '').trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

function findProjectByCwd(cwd) {
  if (!cwd) return null
  return projects.value.find(p => p.cwd && _normCwd(p.cwd) === _normCwd(cwd)) || null
}

function createOrchestratedProject(cwd) {
  // 只有当前是空占位项目时才原位升级并激活；已有正式项目时后台静默纳管，
  // 绝不切走用户正在看的指挥会话，也不清空正在输入的文字或图片。
  const reusable = reusableEmptyActiveProject()
  const background = Boolean(activeProject.value?.cwdLocked && !reusable)
  const project = reusable || {
    id: nextProjectId(),
    name: getCwdBasename(cwd) || t('agent.newProject'),
    cwd: '',
    cwdLocked: false,
    chats: [],
  }
  project.name = getCwdBasename(cwd) || t('agent.newProject')
  project.cwd = cwd
  project.cwdLocked = true
  if (!reusable) projects.value.push(project)
  if (!background) {
    activeProjectId.value = project.id
    activeChatId.value = null
    inputText.value = ''
    pendingImages.value = []
    setLastProjectCwd(cwd)
  } else {
    saveHistory({ immediate: true, force: true })
  }
  return project
}

/**
 * 按目录免弹窗直开项目（CodeHub「历史与常用项目」速开 / 顶栏右键「用其他智能体打开此目录」）。
 * - 已有同目录项目（findProjectByCwd 同一归一）：直接切换并返回其 id；
 * - 没有：优先复用当前完全空的占位项目（否则新建），原位升级为锁定目录的正式项目，
 *   扫描历史会话期间侧栏进入加载态；扫描完成后仍停在本项目且未选中任何会话时，
 *   自动选中第一条最新历史对话（避免「秒开」后停在空白）。
 * @param {string} cwd 项目目录
 * @returns {string|null} 项目 id；cwd 为空返回 null
 */
function openProjectByCwd(cwd) {
  const target = typeof cwd === 'string' ? cwd.trim() : ''
  if (!target) return null
  const existing = findProjectByCwd(target)
  if (existing) {
    switchProject(existing.id)
    return existing.id
  }
  const proj = reusableEmptyActiveProject() || {
    id: nextProjectId(),
    name: '',
    cwd: '',
    cwdLocked: false,
    chats: [],
  }
  // 先写全字段再入列：新建对象只需触发一次响应式更新（与 createOrchestratedProject 同序）
  proj.name = getCwdBasename(target) || t('agent.newProject')
  proj.cwd = target
  proj.cwdLocked = true
  if (!projects.value.includes(proj)) projects.value.push(proj)
  // 后续异步读写一律经响应式代理（新建的原始对象入列后本身不被追踪）
  const live = projects.value.find(p => p.id === proj.id) || proj
  setLastProjectCwd(target)
  switchProject(proj.id)
  saveHistory()
  void (async () => {
    sidebarLoading.value = true
    try {
      await loadProjectChatsFromScan(live, target)
    } catch (_) {
      // 扫描失败：保留已锁定目录的项目页签，给一条可直接发送的新对话，历史由后续刷新补齐
      if (!(live.chats || []).length) {
        const chat = createNewChat()
        chat.cwd = target
        live.chats = [chat]
      }
    } finally {
      sidebarLoading.value = false
    }
    // 兜底选中：扫描未选中任何会话（且用户尚未切去别的项目）时落到最新一条历史对话
    if (activeProjectId.value === proj.id && !activeChatId.value && (live.chats || []).length) {
      switchChat(getLatestChatId(live.chats) || live.chats[0].id)
    }
  })()
  return proj.id
}

async function fetchScanSummaries(cwd = '') {
  // 带 cwd：主进程先按映射目录预筛再截断。不带 cwd 是全局限量（上线前审查 D4）——
  // 别的项目里较新的会话会把本项目的会话挤出前 N 条，下面再按 cwd 过滤就少了
  const result = await invoke('scanSessions', { cwd: cwd || '' }) || {}
  return Array.isArray(result?.sessions) ? result.sessions : null
}

/** 初次打开项目：扫描 + 合并 + 选中（跳转意图 > 运行中 > 上次查看 > 首个） */
async function loadProjectChatsFromScan(proj, cwd) {
  const summaries = await fetchScanSummaries(cwd)
  if (!Array.isArray(summaries)) return
  const scoped = summaries.filter(s => _normCwd(s.cwd) === _normCwd(cwd))
  // 用户改名只落在面板状态（C3）：扫描重建 chat 对象时按 cliSessionId 继承
  const nextChats = runtime.inheritUserTitles(
    scoped.map(s => buildChatFromSessionSummary(s)),
    proj.chats,
  )
  const mergedChats = runtime.mergeScannedChatsPreservingRuntime(proj.chats, nextChats, {
    activeChatId: activeChatId.value,
  })
  proj.chats = mergedChats.length ? sortChatsByRecency(mergedChats) : []
  if (!proj.chats.length) {
    const chat = createNewChat()
    chat.cwd = cwd
    proj.chats = [chat]
  }
  const running = proj.chats.find(c => c.thinking)
  const lastViewed = proj.chats.find(c => c.id === proj._lastViewedChatId)
  const targetId = running?.id || lastViewed?.id || proj.chats[0]?.id || null
  if (targetId) switchChat(targetId)
}

async function refreshProjectSessionsInBackground(project) {
  if (!project?.cwd || !profile.ipc.scanSessions || (typeof profile.ipc.scanSessions !== 'function' && !window.electronAPI?.[profile.ipc.scanSessions])) return null
  let newCount = 0
  try {
    const summaries = await fetchScanSummaries(project.cwd)
    if (!Array.isArray(summaries)) return null
    const scoped = summaries.filter(s => _normCwd(s.cwd) === _normCwd(project.cwd))

    // cache 匹配：保留 _userRenamed / runtime 等前端状态
    const cacheBySid = {}
    for (const chat of project.chats || []) {
      if (chat.cliSessionId) cacheBySid[chat.cliSessionId] = chat
      if (chat.sessionId) cacheBySid[chat.sessionId] = chat
      const rawSessionId = String(chat.sessionId || '')
      const fromKey = rawSessionId.startsWith(profile.sessionPrefix)
        ? rawSessionId.slice(profile.sessionPrefix.length)
        : rawSessionId
      if (fromKey) cacheBySid[fromKey] = chat
    }

    // 竞态防护：thinking 但尚未拿到 cliSessionId 的聊天，等 onAgentDone 后再匹配
    const hasPendingNewChat = (project.chats || []).some(
      c => c.thinking && !c.cliSessionId && !c.filePath
    )

    const nextChats = []
    for (const summary of scoped) {
      const sid = summary.cliSessionId || summary.chatKey || ''
      const cached = cacheBySid[sid] || (summary.chatKey ? cacheBySid[summary.chatKey] : null) || null

      if (cached) {
        if (summary.titleSource === 'user' && summary.title) {
          cached.name = summary.title
          cached._userRenamed = true
          cached.titleSource = 'user'
        } else if (!cached._userRenamed && summary.title) cached.name = summary.title
        cached.updatedAt = runtime.mergeUpdatedAt(cached.updatedAt, summary.updatedAt)
        cached.filePath = summary.filePath || cached.filePath || ''
        cached.cliSessionId = sid || cached.cliSessionId
        if (!cached.cwd && summary.cwd) cached.cwd = summary.cwd
        const nextSize = Number(summary.size ?? summary.fileSize) || 0
        cached.fileSize = nextSize > 0 ? nextSize : (cached.fileSize || null)
        cached.sessionId = cached.sessionId || `${profile.sessionPrefix}${sid}`
        // 注意：磁盘内容比内存新（比如在终端 CLI 里接着聊过）时这里不重读——已有消息的
        // 会话始终以内存为准，重开应用前看不到外部新增的轮次
        nextChats.push(cached)
        continue
      }

      if (hasPendingNewChat) continue
      newCount++
      nextChats.push(buildChatFromSessionSummary(summary))
    }

    // 成功的空扫描同样是权威结果：已删除的绑定会话不能由 panel-state 复活；
    // 运行中会话、未绑定草稿和 metadata-only 历史仍由共享合并规则保留。
    const mergedChats = runtime.mergeScannedChatsPreservingRuntime(project.chats, nextChats, {
      activeChatId: activeChatId.value,
    })
    project.chats = sortChatsByRecency(mergedChats)

    if (!project.chats.length) {
      const chat = createNewChat()
      chat.cwd = project.cwd
      project.chats = [chat]
    }

    if (project.id === activeProjectId.value && !project.chats.find(c => c.id === activeChatId.value)) {
      const fallbackChatId = project.chats[0]?.id || null
      if (fallbackChatId) switchChat(fallbackChatId)
      else activeChatId.value = null
    }

    saveHistory()
    return { newCount, changedCount: 0, totalCount: project.chats?.length || 0 }
  } catch (_) {}
  return null
}

// 已恢复面板先可交互；初始扫描仍按“激活项目 → 其他项目”的顺序发起，
// 合并继续走原有 runtime/空扫描规则。失败只结束扫描中状态，不改已恢复项目。
function startInitialProjectScans() {
  const activeProj = activeProject.value
  const scans = []
  const run = (project, isActive) => {
    if (isActive) initialScanProjectId.value = project.id
    const scan = Promise.resolve()
      .then(() => refreshProjectSessionsInBackground(project))
      .catch(() => null)
      .finally(() => {
        if (isActive && initialScanProjectId.value === project.id) initialScanProjectId.value = ''
      })
    scans.push(scan)
  }
  if (activeProj?.cwdLocked && activeProj?.cwd) run(activeProj, true)
  for (const project of projects.value) {
    if (project === activeProj || !project?.cwdLocked || !project?.cwd) continue
    run(project, false)
  }
  return scans
}

// 会话刷新增强：窗口聚焦自动刷新 + 键盘快捷键（嵌入模式不注册）
if (!embedded) {
  useSessionRefresh(refreshSessions)
}

// ── 顶部信息坞（会话监控面板） ──
const orchDockCollapsed = ref(true)
const dockActiveKey = ref('')
const orchRunningCount = ref(0)
// 折叠态探测到的编排行快照（只换引用、不深追踪）：顶栏从未展开时 <OrchestratorPanel> 尚未挂载，
// 但 probeOrchActivity 已拿到带 runStartedAt / eta 的行，顶栏据此续算「预计还需」胶囊。
const orchProbedRows = shallowRef([])
const orchPanelRef = ref(null)
const orchEnabled = ref(true)
const orchActivityCount = ref(0)
const orchTabActive = computed(() => Boolean(
  dockActiveKey.value === 'sessions' && orchEnabled.value && orchActivityCount.value > 0
))
const topDockExpanded = computed(() => Boolean(!orchDockCollapsed.value && orchTabActive.value))

const ORCH_PROBE_THROTTLE_MS = 1500
let orchProbeThrottleTimer = null
let orchActivityPushTimer = null
let offOrchestratorActivityChanged = null
let lastOrchProbeAt = 0
let orchProbeSeq = 0

function clearOrchProbeThrottle() {
  if (orchProbeThrottleTimer) {
    clearTimeout(orchProbeThrottleTimer)
    orchProbeThrottleTimer = null
  }
}

async function probeOrchActivity() {
  clearOrchProbeThrottle()
  if ((typeof document !== 'undefined' && document.hidden) || !isPanelActive.value || !orchEnabled.value) return
  const cwd = String(activeProject.value?.cwd || '').trim()
  if (!cwd) {
    orchProbeSeq += 1
    orchActivityCount.value = 0
    orchRunningCount.value = 0
    orchProbedRows.value = []
    return
  }
  // TopDock 会话监控面板已展开时直接由 <OrchestratorPanel> 的 @count / @running-count 回传，零重复 IPC
  if (topDockExpanded.value) return
  const seq = ++orchProbeSeq
  lastOrchProbeAt = Date.now()
  try {
    const res = await window.electronAPI?.orchestratorPanelSnapshot?.(cwd)
    if (seq !== orchProbeSeq || String(activeProject.value?.cwd || '').trim() !== cwd) return
    const list = Array.isArray(res) ? res : []
    const selfKey = activeTab.value?.sessionId || ''
    const visibleList = list.filter(r => r?.chatKey !== selfKey)
    orchActivityCount.value = visibleList.length
    orchRunningCount.value = visibleList.filter(r => r?.running).length
    orchProbedRows.value = visibleList
  } catch (_) { /* 探测失败保持现状 */ }
}

function scheduleOrchActivityProbe() {
  if ((typeof document !== 'undefined' && document.hidden) || !isPanelActive.value || !orchEnabled.value) return
  const cwd = String(activeProject.value?.cwd || '').trim()
  if (!cwd) {
    clearOrchProbeThrottle()
    orchActivityCount.value = 0
    orchRunningCount.value = 0
    orchProbedRows.value = []
    return
  }
  if (topDockExpanded.value) return
  if (orchProbeThrottleTimer) return
  const elapsed = Date.now() - lastOrchProbeAt
  const delay = elapsed >= ORCH_PROBE_THROTTLE_MS ? 120 : (ORCH_PROBE_THROTTLE_MS - elapsed)
  orchProbeThrottleTimer = setTimeout(() => {
    orchProbeThrottleTimer = null
    void probeOrchActivity()
  }, delay)
}

// 主进程已确认真实状态跃迁：绕过 1.5s 普通节流，只做 60ms 微合并。
function scheduleFastOrchActivityProbe() {
  if ((typeof document !== 'undefined' && document.hidden) || !isPanelActive.value || !orchEnabled.value) return
  clearOrchProbeThrottle()
  if (orchActivityPushTimer) return
  orchActivityPushTimer = setTimeout(() => {
    orchActivityPushTimer = null
    void probeOrchActivity()
  }, 60)
}

watch(() => activeTab.value?.sessionId || '', () => {
  if (isPanelActive.value) void probeOrchActivity()
})

watch(isPanelActive, (active, prevActive) => {
  if (active) {
    if (activeTab.value) flushTabStream(activeTab.value)
    void probeOrchActivity()
    if (!prevActive && activeChatId.value) {
      nextTick(() => requestAnimationFrame(() => {
        if (activeChatId.value) restoreChatScroll(activeChatId.value)
      }))
    }
  } else {
    if (activeChatId.value) saveChatScroll(activeChatId.value)
    closeSplitSidebarDrawer()
    clearOrchProbeThrottle()
  }
})
watch(() => activeProject.value?.cwd || '', () => {
  if (isPanelActive.value) {
    void probeOrchActivity()
  } else {
    clearOrchProbeThrottle()
    orchActivityCount.value = 0
    orchRunningCount.value = 0
    orchProbedRows.value = []
  }
})
onMounted(async () => {
  offOrchestratorActivityChanged = window.electronAPI?.onOrchestratorActivityChanged?.(() => {
    scheduleFastOrchActivityProbe()
  }) || null
  try {
    const r = await window.electronAPI?.getOrchestrationEnabled?.()
    if (r && typeof r.enabled === 'boolean') orchEnabled.value = r.enabled
  } catch (_) { /* 读取失败按默认开启 */ }
  void probeOrchActivity()
})
onBeforeUnmount(() => {
  clearOrchProbeThrottle()
  if (orchActivityPushTimer) { clearTimeout(orchActivityPushTimer); orchActivityPushTimer = null }
  offOrchestratorActivityChanged?.()
  offOrchestratorActivityChanged = null
})

// 会话被（任意窗口的）会话控制台删除：从内存 projects 清理该 chat
let offOrchSessionDeleted = null
onMounted(() => {
  offOrchSessionDeleted = window.electronAPI?.onOrchestratorSessionDeleted?.((data) => {
    const key = data?.chatKey || ''
    if (!key) return
    scheduleOrchActivityProbe()
    if (data?.provider && data.provider !== profile.provider) return
    let touched = false
    for (const p of projects.value) {
      const before = p.chats?.length || 0
      if (!before) continue
      for (const c of p.chats || []) {
        if (c.sessionId === key) releaseTabAttachmentMemory(c.id)
      }
      p.chats = (p.chats || []).filter(c => c.sessionId !== key)
      if (p.chats.length !== before) touched = true
    }
    if (!touched) return
    if (activeProject.value && !activeProject.value.chats.some(c => c.id === activeChatId.value)) {
      activeChatId.value = activeProject.value.chats[0]?.id || null
    }
    saveHistory({ immediate: true })
  })
})
onBeforeUnmount(() => { offOrchSessionDeleted?.(); offOrchSessionDeleted = null })

// 会话被（编排 MCP / 会话控制台 / 其他窗口侧栏）重命名：同步内存 chats 用户级标题并锁定防回退
let offOrchSessionRenamed = null
onMounted(() => {
  offOrchSessionRenamed = window.electronAPI?.onOrchestratorSessionRenamed?.((data) => {
    const key = String(data?.chatKey || '')
    const cliId = String(data?.cliSessionId || '')
    const filePath = String(data?.filePath || '')
    const title = String(data?.title || '').trim()
    if (!title || (!key && !cliId && !filePath)) return
    if (data?.provider && data.provider !== profile.provider) return
    let touched = false
    for (const p of projects.value) {
      for (const c of p.chats || []) {
        const matched = (key && c.sessionId === key)
          || (cliId && c.cliSessionId === cliId)
          || (filePath && c.filePath === filePath)
        if (!matched) continue
        if (c.name !== title || !c._userRenamed || c.titleSource !== 'user') {
          c.name = title
          c._userRenamed = true
          c.titleSource = 'user'
          touched = true
        }
      }
    }
    if (touched) saveHistory({ immediate: true })
  })
})
onBeforeUnmount(() => { offOrchSessionRenamed?.(); offOrchSessionRenamed = null })

watch(activeProjectId, () => { orchDockCollapsed.value = true })
const taskSurfaceView = computed(() => {
  const taskSurface = profile.taskSurface
  if (!taskSurface || typeof taskSurface.getView !== 'function') return null
  const tab = activeTab.value
  if (!tab) return null
  try {
    return taskSurface.getView(tab, buildProfileCtx()) || null
  } catch (_) {
    return null
  }
})
const taskDockKey = computed(() => profile.taskSurface?.tabKey || 'task')
const taskTabActive = computed(() => Boolean(taskSurfaceView.value?.visible && dockActiveKey.value === taskDockKey.value))
const backgroundTasks = computed(() => deriveTabBackgroundTasks(activeTab.value))
const backgroundTabActive = computed(() => Boolean(backgroundTasks.value.length > 0 && dockActiveKey.value === 'background'))
// 折叠态「预计还需」：与 OrchestratorPanel.etaSummaryOf 同口径——只统计可估时的运行中会话
// （running && runStartedAt > 0 && eta.estimatedSeconds > 0 && eta.maxMinutes > 0），取并行剩余上限的最大值，
// 向上取整到分钟且至少 1 分钟；全部超出预估计输出「已超出预估」。无可估时运行会话 / 运行数为 0 返回空串
// （TopDock 据此停掉 1s 心跳：无编排运行时零定时器）。
function orchDockEtaLabel(nowMs) {
  // 展开态探测已暂停（零重复 IPC），手里的行是展开前的旧数据：交给 <OrchestratorPanel> 的实时闭包
  if (topDockExpanded.value || orchRunningCount.value === 0 || orchProbedRows.value.length === 0) return ''
  const now = Number.isFinite(nowMs) ? nowMs : Date.now()
  let estimatedCount = 0
  let overtimeCount = 0
  let remainingMs = 0
  for (const row of orchProbedRows.value) {
    const maxSec = Number(row?.eta?.maxMinutes) * 60
    if (!row?.running || !(row.runStartedAt > 0) || !(row.eta?.estimatedSeconds > 0) || !(maxSec > 0)) continue
    estimatedCount += 1
    const leftMs = row.runStartedAt + maxSec * 1000 - now
    if (leftMs <= 0) overtimeCount += 1
    else remainingMs = Math.max(remainingMs, leftMs)
  }
  if (estimatedCount === 0) return ''
  if (overtimeCount === estimatedCount) return t('agent.orchPanelEtaSummaryOvertime')
  return t('agent.orchPanelEtaSummary', { n: Math.max(1, Math.ceil(remainingMs / 60000)) })
}
const orchDockTabs = computed(() => {
  if (!orchEnabled.value || orchActivityCount.value === 0) return []
  return [{
    key: 'sessions',
    label: t('agent.topDockTabSessions'),
    badge: orchRunningCount.value ? String(orchRunningCount.value) : '',
    accent: true,
    // 函数型副标签：由 TopDock 的 1s 心跳按秒续算；面板展开后以 <OrchestratorPanel> 经 provide 推送的实时闭包为准
    subLabel: orchDockEtaLabel,
  }]
})
const dockTabs = computed(() => {
  const tabs = []
  const view = taskSurfaceView.value
  if (view?.visible) {
    tabs.push({
      key: taskDockKey.value,
      label: t(profile.taskSurface?.labelKey || 'agent.topDockTabTask'),
      badge: view.badge ? String(view.badge) : '',
    })
  }
  if (backgroundTasks.value.length > 0) {
    tabs.push({
      key: 'background',
      label: t('agent.topDockTabBackground'),
      badge: String(backgroundTasks.value.length),
    })
  }
  tabs.push(...orchDockTabs.value)
  return tabs
})
watch(() => Boolean(taskSurfaceView.value?.visible), (visible, previous) => {
  if (visible && !previous) {
    dockActiveKey.value = taskDockKey.value
    orchDockCollapsed.value = false
  }
})
watch(orchDockCollapsed, collapsed => {
  if (dockActiveKey.value !== taskDockKey.value) return
  if (!activeTab.value) return
  try {
    profile.taskSurface?.toggleCollapsed?.(activeTab.value, collapsed)
  } catch (_) {}
})
function dismissTaskSurface() {
  if (!activeTab.value) return
  try {
    profile.taskSurface?.dismiss?.(activeTab.value, buildProfileCtx())
  } catch (_) {}
}
function openBackgroundTasksDock() {
  if (!backgroundTasks.value.length) return
  dockActiveKey.value = 'background'
  orchDockCollapsed.value = false
}
function jumpToBackgroundTaskMessage(messageId) {
  jumpToMessage(messageId, { behavior: 'smooth' })
}
function refreshOrchPanel() {
  void orchPanelRef.value?.refresh?.()
}
function onOrchestratorPanelCount(value) {
  const count = Math.max(0, Number(value) || 0)
  // visibleRows 的 immediate watch 会在子组件挂载、首个快照返回前先发一次 0；
  // 忽略这一次瞬时 0，避免把正在挂载的会话页签立即卸载。真实空快照到达时 ref 已就绪，照常归零。
  if (count === 0 && !orchPanelRef.value && orchActivityCount.value > 0) return
  orchActivityCount.value = count
}

// 指挥控制台"跳转"（跨项目）：codebuddy 会话切到对应 chat
const _pendingJumpSessionId = ref(null)

async function onOrchestratorPanelJump(row) {
  if (!row) return
  if (row.provider === profile.provider) {
    let targetProj = null
    let chat = null
    for (const p of projects.value) {
      const hit = (p.chats || []).find(c => c.sessionId === row.chatKey)
      if (hit) { targetProj = p; chat = hit; break }
    }
    if (chat && targetProj) {
      if (activeProjectId.value !== targetProj.id) switchProject(targetProj.id)
      switchChat(chat.id)
      return
    }
    if (!row.cwd) return
    let proj = findProjectByCwd(row.cwd)
    if (!proj) {
      // 项目不存在：按 cwd 新建（跳转=用户明确意图）
      const id = nextProjectId()
      const name = String(row.cwd).replace(/[\\/]+$/, '').split(/[\\/]/).pop() || t('agent.newProject')
      proj = { id, name, cwd: row.cwd, cwdLocked: true, chats: [] }
      projects.value.push(proj)
      setLastProjectCwd(row.cwd)
    }
    if (activeProjectId.value !== proj.id) switchProject(proj.id)
    _pendingJumpSessionId.value = row.chatKey
    sidebarLoading.value = true
    try { await loadProjectChatsFromScan(proj, proj.cwd) } finally { sidebarLoading.value = false }
    // 扫描后消费跳转意图
    const target = (proj.chats || []).find(c =>
      c.sessionId === _pendingJumpSessionId.value || c.cliSessionId === _pendingJumpSessionId.value)
      || findPreferredChat(proj.chats || [], {
        chatKeyTail: row.chatKeyTail || row.chatKey || '',
        title: row.title || '',
      })
    if (target) switchChat(target.id)
    _pendingJumpSessionId.value = null
  } else {
    const target = profile.navigation.jumpTargets?.[row.provider]
    if (target) void switchToAgent(target, row)
  }
}

let pendingExternalSessionJump = null
async function consumeExternalSessionJump() {
  const row = pendingExternalSessionJump
  if (!row || !isReady.value || !isPanelActive.value) return
  pendingExternalSessionJump = null
  await onOrchestratorPanelJump({ ...row, provider: profile.provider })
}
function onExternalSessionJump(event) {
  const detail = event?.detail || {}
  if (detail._codehubShellReplay !== true || detail.agentKey !== profile.agentKey) return
  pendingExternalSessionJump = { ...detail, provider: profile.provider }
  void nextTick(consumeExternalSessionJump)
}

// ── run mode / model / effort：运行时为权威；缺失时仅显示配置/静态回退，不回写运行时能力 ──
// 模型与档位必须在第一条消息之前就能选。profile 可声明面板级加载器（只读 ACP 能力协商）：
// 结果用于尚无会话数据的当前 tab；已有数据的会话始终以自己的 ACP 数据为准。
const panelCapabilities = ref(null)
const capabilitiesLoading = ref(false)
let capabilitiesRequest = 0
let capabilitiesInFlightKey = ''
let capabilitiesFailedKey = ''
let capabilitiesFailedAt = 0
const CAPABILITIES_RETRY_COOLDOWN_MS = 30000

/** An API channel is usable for a read-only capability probe; account mode is never probed here. */
const channelConfigured = computed(() => {
  const defaults = providerDefaults.value
  if (defaults.hasApiKey === undefined) return true
  return defaults.hasApiKey === true
})
const canProbeCapabilities = computed(() => (
  channelConfigured.value && providerDefaults.value.authMode === 'apiKey'
))
/**
 * 账号模式的只读登录态（ui-contract §3.2）：由主进程用现成的只读检查给出（profile.loadLoginState：
 * CLI 的 login --status，或登录标志条目在不在），面板不发起登录。
 * '' = 不在账号模式，或 profile 没有读取器；'pending' = 读取中；其余为主进程给出的结果。
 */
const accountLoginState = ref('')
const ACCOUNT_LOGIN_STATE_TTL_MS = 5000
let accountLoginStateRequest = 0
let accountLoginStateLoadedAt = 0
let accountLoginStateInFlight = null
async function loadAccountLoginState({ force = false } = {}) {
  if (providerDefaults.value.authMode !== 'account' || !profile.loadLoginState) {
    accountLoginStateRequest += 1 // 之前发出的读取作废
    accountLoginState.value = ''
    accountLoginStateInFlight = null
    return
  }
  // 进行中的读取不重复发起；刚读到的结果短时间内复用（挂载时默认值会读两次）。设置页可能刚登录
  // 成功，那条通知用 force 重新读。
  if (!force && accountLoginStateInFlight) return accountLoginStateInFlight
  const settled = accountLoginState.value === 'loggedIn' || accountLoginState.value === 'loggedOut'
  if (!force && settled && Date.now() - accountLoginStateLoadedAt < ACCOUNT_LOGIN_STATE_TTL_MS) return
  const token = ++accountLoginStateRequest
  accountLoginState.value = 'pending'
  const request = (async () => {
    try {
      const result = await profile.loadLoginState({ invoke })
      // 读取期间切走了账号模式，或又发起了新的读取：旧结果作废
      if (token !== accountLoginStateRequest) return
      accountLoginState.value = result?.loggedIn === true ? 'loggedIn' : 'loggedOut'
      accountLoginStateLoadedAt = Date.now()
    } catch (_) {
      if (token !== accountLoginStateRequest) return
      accountLoginState.value = 'loggedOut'
    } finally {
      if (accountLoginStateInFlight === request) accountLoginStateInFlight = null
    }
  })()
  accountLoginStateInFlight = request
  return request
}
/**
 * 模型与思考强度的不可选状态（ui-contract §3.2）：
 *   'unconfigured'   API Key 渠道模式（含默认）下没有带 Key 的可用渠道；
 *   'account'        账号模式且未确认登录（登录态读取中，或确实未登录）；
 *   'account-ready'  账号模式且已登录；
 *   ''               API Key 渠道可用。
 * 账号模式下已配置值与静态档位一律不冒充可选项，只有会话自己报告过的运行时数据可选。
 */
const composerAuthState = computed(() => {
  const defaults = providerDefaults.value
  if (defaults.authMode === 'account') return accountLoginState.value === 'loggedIn' ? 'account-ready' : 'account'
  if (defaults.hasApiKey === false) return 'unconfigured'
  return ''
})
// 账号模式已登录时，声明了 accountRuntimeProbe 的 profile（AGY：ACP 运行时模型）允许只读能力探测；
// 未登录/其它 profile 仍按原规则不探测。命令清单探测仍只走 canProbeCapabilities。
const canProbeAccountCapabilities = computed(() => (
  composerAuthState.value === 'account-ready'
  && profile.capabilities?.accountRuntimeProbe === true
))
function panelCapabilitiesKey(project) {
  return [project?.cwd || '', providerDefaults.value.providerId || '', providerDefaults.value.authMode || ''].join('\u0000')
}
function seedTabCapabilities(tab) {
  if (!tab || !panelCapabilities.value) return
  // 已有真实会话能力的 tab 以 session/new/load 为准；新对话在 defaults 晚到时允许用同一份
  // 只读探测结果重放一次，避免探测会话的 currentValue（CLI 内置默认）污染渠道默认模型。
  if (tab._sessionCapabilities && tab.cliSessionId) return
  profile.applyRuntimeCapabilities?.(tab, panelCapabilities.value, {
    preserveSelection: true,
    defaults: providerDefaults.value,
  })
}
async function refreshPanelCapabilities() {
  if (!profile.loadRuntimeCapabilities) return
  const project = activeProject.value
  if (!project?.cwdLocked || !project.cwd) return
  const tab = activeTab.value
  if (!tab) return
  if (!canProbeCapabilities.value && !canProbeAccountCapabilities.value) return
  const key = panelCapabilitiesKey(project)
  if (panelCapabilities.value && panelCapabilities.value.key === key) {
    seedTabCapabilities(tab)
    return
  }
  if (capabilitiesInFlightKey === key) return
  if (capabilitiesFailedKey === key && Date.now() - capabilitiesFailedAt < CAPABILITIES_RETRY_COOLDOWN_MS) return
  const token = ++capabilitiesRequest
  capabilitiesInFlightKey = key
  capabilitiesLoading.value = true
  try {
    const result = await profile.loadRuntimeCapabilities({ cwd: project.cwd, tab, invoke })
    if (token !== capabilitiesRequest) return
    panelCapabilities.value = result?.ok === false ? null : { ...result, key }
    if (!panelCapabilities.value) {
      capabilitiesFailedKey = key
      capabilitiesFailedAt = Date.now()
    } else {
      capabilitiesFailedKey = ''
      seedTabCapabilities(tab)
    }
  } catch (_) {
    if (token !== capabilitiesRequest) return
    panelCapabilities.value = null
    capabilitiesFailedKey = key
    capabilitiesFailedAt = Date.now()
  } finally {
    if (token === capabilitiesRequest) {
      capabilitiesInFlightKey = ''
      capabilitiesLoading.value = false
    }
  }
}

const effortRuntime = computed(() => profile.getEffortRuntime?.({
  tab: activeTab.value,
  capabilities: panelCapabilities.value,
  defaults: providerDefaults.value,
}) || {})
const runtimeEffortOptions = computed(() => {
  const runtime = effortRuntime.value || {}
  const explicit = Array.isArray(runtime.options) ? runtime.options : []
  if (explicit.length) {
    return explicit
      .map(option => (typeof option === 'string' ? { id: option } : option))
      .filter(option => option && String(option?.id ?? '').trim())
  }
  return resolveEffortOptions(profile, runtime)
})
// 渠道自己声明的档位（公开配置里的 effortOptions）：有的渠道配置声明了档位，档位确实到得了请求，主进程把它们随配置
// 回传。这是渠道的数据，可以选；与 profile 的档位清单取交集（名字仍来自 profile），清单里没有的只给 id。
const channelEffortOptions = computed(() => {
  if (profile.effort.source !== 'static') return []
  const declared = (Array.isArray(providerDefaults.value.effortOptions) ? providerDefaults.value.effortOptions : [])
    .map(id => String(id ?? '').trim())
    .filter(Boolean)
  if (!declared.length) return []
  const byId = new Map(runtimeEffortOptions.value.map(option => [String(option.id), option]))
  return declared.map(id => byId.get(id) || { id })
})
const selectableEffortOptions = computed(() => (channelEffortOptions.value.length
  ? channelEffortOptions.value
  : runtimeEffortOptions.value))
// 静态档位在 API Key 渠道下到不了请求的 profile（自己声明 effort.apiKeyModeNote）：由模型服务端决定，
// 不列出、不可选，占位处直接说明（ui-contract §3.2）。账号模式仍按“登录后可选 / 未配置”处理。
// 渠道声明了档位时（见上）不适用：那一种渠道的档位到得了请求。
const effortDecidedByServer = computed(() => Boolean(profile.effort.apiKeyModeNote)
  && profile.effort.source === 'static' && !composerAuthState.value
  && !channelEffortOptions.value.length)
// 账号模式已登录后的真实思考强度清单（由 profile 从账号目录里所选模型的 supportedEfforts 读取，
// 例如 CLI 本地账号目录）；空数组时沿用原有不可选/占位行为。
const accountEffortOptions = computed(() => {
  if (composerAuthState.value !== 'account-ready' || typeof profile.getAccountEffortOptions !== 'function') return []
  const options = profile.getAccountEffortOptions({
    defaults: providerDefaults.value,
    selectedModel: activeTab.value?.model || defaultModel.value || providerDefaults.value.model || '',
  })
  return Array.isArray(options) ? options.filter(option => option && String(option?.id ?? '').trim()) : []
})
const availableEffortOptions = computed(() => {
  if (accountEffortOptions.value.length) return accountEffortOptions.value
  return resolveComposerOptions({
    // 静态档位不是会话数据：不可选状态下同样不列出（禁止用静态列表冒充）。
    runtime: (composerAuthState.value || effortDecidedByServer.value) && profile.effort.source === 'static' ? [] : selectableEffortOptions.value,
    configured: [providerDefaults.value.thoughtLevel || providerDefaults.value.effort || ''],
    unavailable: Boolean(composerAuthState.value) || effortDecidedByServer.value,
  })
})
// 账号模式已登录、profile 声明了账号档位来源，但当前模型确实没有声明任何支持的档位。
const accountEffortUnsupported = computed(() => (
  composerAuthState.value === 'account-ready'
  && typeof profile.getAccountEffortOptions === 'function'
  && !accountEffortOptions.value.length
  && accountModelOptions.value.length > 0
  && !modelDefaultsLoadFailed.value
))
const modelRuntime = computed(() => profile.getModelRuntime?.({ tab: activeTab.value, capabilities: panelCapabilities.value, defaults: providerDefaults.value }) || {})
// 账号模式已登录后的真实模型目录（由 profile 从公开配置读取，例如 CLI 本地账号目录）；
// 只有 profile 明确声明并经账号态确认才提供，空数组时沿用原有不可选/占位行为。
const accountModelOptions = computed(() => {
  if (composerAuthState.value !== 'account-ready' || typeof profile.getAccountModelOptions !== 'function') return []
  const options = profile.getAccountModelOptions({ defaults: providerDefaults.value })
  return Array.isArray(options) ? options.filter(option => option && String(option?.id ?? '').trim()) : []
})
const availableModelOptions = computed(() => {
  if (accountModelOptions.value.length) return accountModelOptions.value
  return resolveComposerOptions({
    runtime: modelRuntime.value.options,
    configured: [
      ...(Array.isArray(providerDefaults.value.modelOptions) ? providerDefaults.value.modelOptions : []),
      ...(Array.isArray(providerDefaults.value.models) ? providerDefaults.value.models : []),
      providerDefaults.value.model || '',
      activeTab.value?.model || '',
      ...(channelConfigured.value && profile.defaultModelOption ? [profile.defaultModelOption] : []),
    ],
    unavailable: Boolean(composerAuthState.value),
  })
})
function modelForTab(tab) {
  const defaults = typeof providerDefaults !== 'undefined' ? providerDefaults.value : undefined
  const runtime = profile.getModelRuntime?.({ tab, capabilities: panelCapabilities.value, defaults }) || {}
  return runtime.currentValue
    || tab?.model
    || defaultModel.value
    || ''
}
const runtimeModelValue = computed(() => modelForTab(activeTab.value))
// 没有可选项时选中占位项（value=""）：会话里残留的已选值不在选项里时，下拉不至于显示成空白。
const modelSelectValue = computed(() => (availableModelOptions.value.length ? runtimeModelValue.value : ''))
const effortSelectValue = computed(() => (availableEffortOptions.value.length ? (activeTab.value?.effort || '') : ''))
const runModeRuntime = computed(() => profile.getRunModeRuntime?.({ tab: activeTab.value, capabilities: panelCapabilities.value }) || {})
const availableRunModes = computed(() => {
  if (!profile.getRunModeRuntime) return profile.runModes
  return presentRunModes(resolveComposerOptions({
    runtime: runModeRuntime.value.options,
    fallback: profile.runModes,
  }))
})
const composerUsesFallbackOptions = computed(() => Boolean(
  modelDefaultsLoadFailed.value
  || (profile.getModelRuntime && !(modelRuntime.value.options || []).length && availableModelOptions.value.length)
  || (profile.getRunModeRuntime && !(runModeRuntime.value.options || []).length && availableRunModes.value.length)
  || (profile.effort.source === 'acp-runtime' && !runtimeEffortOptions.value.length && availableEffortOptions.value.length)
))
const showSendConfigurationHint = ref(false)
function setModel(model) {
  const tab = activeTab.value
  if (!tab || !availableModelOptions.value.some(option => option.id === model)) return
  tab._modelExplicit = true
  if (tab.model === model) return
  tab.model = model
  const result = profile.onModelChange?.({ tab, model, invoke })
  saveHistory()
  return result
}
function setRunMode(mode) {
  const tab = activeTab.value
  if (!tab) return
  const next = resolveRunMode(profile, mode).id
  const liveMode = String(profile.getRunModeRuntime?.({ tab })?.currentValue || '')
  // tab 里保存的是用户选择，liveMode 才是 ACP 当前值；两者不一致时，即使用户再次点同一个
  // 选项也要重新 set_mode（例如 resume 后或只读探测曾给出另一个会话的 default）。
  if (tab.runMode === next && (!liveMode || liveMode === next)) return
  tab.runMode = next
  profile.onRunModeChange?.({ tab, mode: next, invoke })
  saveHistory()
}
function setEffort(effort) {
  const tab = activeTab.value
  if (!tab || !availableEffortOptions.value.some(option => option.id === effort)) return
  if (tab.effort === effort) return
  tab._effortExplicit = true
  tab.effort = effort
  const result = profile.onEffortChange?.({ tab, effort, invoke })
  saveHistory()
  return result
}

// Reasoning-effort levels across providers, low → high. Used only to pick a real fallback when the
// current level is not offered by the newly selected model / runtime capability set.
const EFFORT_ORDER = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']

function resolveFallbackEffortId(current, options, preferred = '') {
  const ids = (Array.isArray(options) ? options : [])
    .map(option => String(typeof option === 'string' ? option : (option?.id ?? '')).trim())
    .filter(Boolean)
  if (!ids.length) return ''
  const currentId = String(current || '').trim().toLowerCase()
  if (currentId && ids.includes(currentId)) return currentId
  const rank = id => EFFORT_ORDER.indexOf(String(id || '').trim().toLowerCase())
  const currentRank = rank(currentId)
  if (currentId && currentRank >= 0) {
    let best = ''
    let bestDistance = Infinity
    for (const id of ids) {
      const valueRank = rank(id)
      if (valueRank < 0) continue
      const distance = Math.abs(valueRank - currentRank)
      if (distance < bestDistance || (distance === bestDistance && valueRank > rank(best))) {
        best = id
        bestDistance = distance
      }
    }
    if (best) return best
  }
  const preferredId = String(preferred || '').trim().toLowerCase()
  if (preferredId && ids.includes(preferredId)) return preferredId
  return ids[0]
}

// Never keep a session-level effort that the current model/runtime does not offer: clamp it to the nearest
// offered level and persist through the provider hook (Claude/Codex/Antigravity raw English values).
function clampEffortToAvailable(tab = activeTab.value) {
  if (!tab) return false
  const options = availableEffortOptions.value
  if (!options.length) return false
  const current = String(tab.effort || '')
  if (!current) return false
  if (options.some(option => String(option?.id ?? '') === current)) return false
  const preferred = providerDefaults.value.thoughtLevel || providerDefaults.value.effort || profile.effort.default || ''
  const next = resolveFallbackEffortId(current, options, preferred)
  if (!next || next === current) return false
  tab.effort = next
  profile.onEffortChange?.({ tab, effort: next, invoke })
  saveHistory()
  return true
}

function effectiveEffortForTab(tab = activeTab.value) {
  const effort = String(tab?.effort || '').trim()
  if (!effort) return ''
  const options = availableEffortOptions.value
  // Controls unavailable (e.g. a channel whose levels never reach the request): keep a valid raw value
  // for the existing payload behavior; unknown/localized values are never sent.
  if (!options.length) return EFFORT_ORDER.includes(effort.toLowerCase()) ? effort.toLowerCase() : ''
  if (options.some(option => String(option?.id ?? '') === effort)) return effort
  const preferred = providerDefaults.value.thoughtLevel || providerDefaults.value.effort || profile.effort.default || ''
  return resolveFallbackEffortId(effort, options, preferred)
}

// 模型 / 思考强度下拉没有可选项时的占位文案（ui-contract §3.2）：账号模式未登录 →「登录后可选」
// （登录态读取中沿用「加载中…」）；API Key 模式没有可用渠道、或账号模式已登录但没有真实来源 →「未配置」；
// 配置读取失败 →「加载失败」；能力读取中沿用「加载中…」；其余情况为通用「请选择」。
const composerPlaceholderKey = computed(() => {
  const state = composerAuthState.value
  if (state === 'account') return accountLoginState.value === 'pending' ? 'chat.loading' : 'agent.composerLoginToSelect'
  if (state === 'unconfigured' || state === 'account-ready') return 'agent.composerNotConfigured'
  if (modelDefaultsLoadFailed.value) return 'agent.composerLoadFailed'
  if (capabilitiesLoading.value) return 'chat.loading'
  return 'agent.composerSelect'
})
const modelSelectorPlaceholder = computed(() => (
  accountModelOptions.value.length ? t('agent.composerSelect') : t(composerPlaceholderKey.value)
))
// API Key 渠道下档位到不了请求的 profile（见 effortDecidedByServer）：说明由模型服务端决定；配置读取失败时仍说“加载失败”。
const effortSelectorPlaceholder = computed(() => (effortDecidedByServer.value && !modelDefaultsLoadFailed.value
  ? t(profile.effort.apiKeyModeNote)
  : (accountEffortOptions.value.length
    ? t('agent.composerSelect')
    : (accountEffortUnsupported.value && profile.effort.accountUnsupportedNote
      ? t(profile.effort.accountUnsupportedNote)
      : t(composerPlaceholderKey.value)))))
/**
 * 状态区的一行（ui-contract §3.1 / §3.2）：未配置渠道 →「未配置 + 去配置」；账号模式确实未登录 →
 * 「登录后可选 + 去登录」。两者都常驻，不必先发送一次被拦截；发送被配置 / 就绪检查拦截后换成拦截说明。
 * 「去登录」只打开设置页（登录入口在那里），不发起登录。没有要显示的内容时为 null。
 */
const composerStatus = computed(() => {
  const state = composerAuthState.value
  if (showSendConfigurationHint.value) return { key: 'agent.composerConfigureBeforeSend', action: 'settings' }
  if (state === 'unconfigured') return { key: 'agent.composerNotConfiguredHint', action: 'settings' }
  if (state === 'account' && accountLoginState.value === 'loggedOut') return { key: 'agent.composerLoginHint', action: 'login' }
  return null
})

const isActiveTabHistoryDeferred = computed(() => {
  const deferred = profile.history?.deferred
  if (!deferred?.isDeferred) return false
  const tab = activeTab.value
  if (!tab) return false
  try {
    return Boolean(deferred.isDeferred(tab, {
      tab,
      activeTab: tab,
      project: activeProject.value,
      defaults: providerDefaults.value,
      invoke,
      profile,
      panelCapabilities: panelCapabilities.value,
      t,
    }))
  } catch (_) {
    return false
  }
})

const deferredHistoryHint = computed(() => {
  if (!isActiveTabHistoryDeferred.value) return ''
  const deferred = profile.history?.deferred
  if (!deferred) return ''
  const tab = activeTab.value
  const ctx = {
    tab,
    activeTab: tab,
    project: activeProject.value,
    defaults: providerDefaults.value,
    invoke,
    profile,
    panelCapabilities: panelCapabilities.value,
    t,
  }
  try {
    const described = deferred.describe?.(tab, ctx)
    if (typeof described === 'string' && described.trim()) return described
    if (described?.key) return t(described.key, described.params || {})
  } catch (_) {}
  const key = deferred.hintKey || 'agent.deferredHistoryHint'
  const guard = tab?.historyLoadGuard
  if (guard && typeof guard === 'object' && guard.shouldDefer) {
    return t(key, {
      size: (Number(guard.fileSize || 0) / 1024).toFixed(0),
      count: Number(guard.tailLargeOutputCount || 0),
      maxLen: (Number(guard.tailMaxOutputChars || 0) / 1024).toFixed(1),
    })
  }
  return t(key)
})

async function loadDeferredHistory(tab) {
  if (!tab) return
  const deferred = profile.history?.deferred
  try {
    await deferred?.load?.(tab, {
      tab,
      activeTab: tab,
      project: activeProject.value,
      defaults: providerDefaults.value,
      invoke,
      profile,
      panelCapabilities: panelCapabilities.value,
      t,
    })
    if (tab.hasMoreHistory) {
      tab._diskPaged = true
      elasticHistory.updateDiskState(tab.id, {
        diskHasMore: true,
        diskTruncated: Boolean(tab._diskTruncated),
        diskPageLoaded: Number(tab.currentPage) || 0,
      })
      syncHistoryTopNotice(tab)
    }
  } catch (_) {}
  saveHistory()
}

// ── 发送 ──
async function sendMessage(textOverride = null, targetTab = null) {
  if (isComposing.value) return { status: 'rejected', reason: 'composing' }
  const isQueuedFlush = Boolean(targetTab)
  if (!isQueuedFlush && typeof textOverride !== 'string' && voiceDictation.isListening.value) {
    await voiceDictation.flushBeforeSend()
  }
  const tab = targetTab || activeTab.value
  const rawText = typeof textOverride === 'string'
    ? textOverride
    : (inputEl.value?.value || inputText.value || '')
  let text = rawText.trim()
  const composerAttachments = isQueuedFlush ? [] : [...getPendingImagesForScope(tab?.id)]
  if ((!text && !composerAttachments.length) || !tab) return { status: 'rejected', reason: 'empty' }
  if (!isQueuedFlush) sessionDraft.clearTimer()
  const ownerProject = isQueuedFlush
    ? projects.value.find((project) => (project?.chats || []).some((chat) => chat.id === tab.id)) || null
    : activeProject.value
  if (!ownerProject?.cwdLocked) return { status: 'rejected', reason: 'cwd' }
  if (typeof isActiveTabHistoryDeferred !== 'undefined' && isActiveTabHistoryDeferred.value && !isQueuedFlush) {
    return { status: 'rejected', reason: 'history-deferred' }
  }
  // 兼容旧数据：缺字段发送前补齐
  if (!tab.runMode) tab.runMode = profile.defaultRunMode

  // 本地命令（含公共 model 命令与各家 dispatch）：先于回合锁定分支，绝不把本地命令作为消息发给 CLI。
  if (text.startsWith('/') && typeof executeComposerCommand === 'function') {
    let result = null
    try {
      result = await executeComposerCommand(text, buildProfileCtx())
    } catch (_) {
      result = { outcome: 'done' }
    }
    if (result?.outcome === 'done') {
      if (!isQueuedFlush) {
        inputText.value = ''
        if (inputEl.value) inputEl.value.value = ''
        if (typeof clearComposerAssist === 'function') clearComposerAssist()
        void sessionDraft.clearDraftForChat(tab)
        nextTick(() => {
          if (textareaAutosize?.resizeNow) textareaAutosize.resizeNow()
        })
      }
      if (result.toastKey) {
        ElMessage.info({ message: t(result.toastKey, result.toastParams || {}), duration: 2200 })
      }
      if (result.message) {
        const systemText = typeof result.message === 'string' ? result.message : String(result.message.text || result.message)
        if (systemText && typeof pushTabMessage === 'function') {
          pushTabMessage(tab, { id: nextMsgId(), role: 'system', text: systemText })
          smartScrollToBottom(tab.id)
        }
      }
      saveHistory()
      return { status: 'local-done' }
    }
    if (result?.outcome === 'inject' && typeof result.prompt === 'string') {
      text = result.prompt
    } else if (result?.outcome === 'inject_async' && typeof result.handler === 'function') {
      try {
        const injected = await result.handler()
        if (typeof injected === 'string') text = injected
      } catch (_) {
        return { status: 'local-done' }
      }
    } else if (result?.outcome === 'passthrough') {
      if (typeof result.text === 'string' && result.text.trim()) text = result.text
    }
    if (!text && !composerAttachments.length) return { status: 'rejected', reason: 'empty' }
  }

  // resume 绑定由 provider 主进程维护，渲染端无额外 claim。
  if (runtime.isTurnLocked(tab)) {
    // 带图片 / 文件的消息不排队：排队只存文字，本轮结束发出去时附件不在（附件还留在输入框里）。
    // 内容原样留在输入框，等本轮结束后再发
    if (composerAttachments.length) {
      ElMessage.info({ message: t(profile.i18n.queuedWithAttachments), duration: 4000 })
      return { status: 'rejected', reason: 'queued-attachments' }
    }
    const hadQueuedInput = Boolean(tab._queuedInput)
    tab._queuedInput = text
    if (!isQueuedFlush) {
      inputText.value = ''
      void sessionDraft.clearDraftForChat(tab)
      if (!hadQueuedInput) {
        ElMessage.info({ message: t(profile.i18n.queued), duration: 1600 })
      }
    }
    return { status: 'queued' }
  }

  // 设置变更时仍在运行的会话，到实际发送（含 queued flush）前才跟随未固定的默认字段。
  applyCliAgentDefaultSelections(tab, providerDefaults.value, {
    sessionModel: Boolean(profile.capabilities.sessionModel),
    locked: false,
  })
  if (typeof clearTabAuthFailureHints === 'function') {
    clearTabAuthFailureHints(tab)
  } else if (Array.isArray(tab.messages)) {
    const authHintText = typeof t === 'function' ? t('agent.authFailureHint') : ''
    for (let i = tab.messages.length - 1; i >= 0; i -= 1) {
      const m = tab.messages[i]
      if (m?.role === 'system' && (m._authFailure === true || (m._action === 'settings' && authHintText && m.text === authHintText))) {
        tab.messages.splice(i, 1)
      }
    }
  }

  const imageAttachments = composerAttachments
    .filter(img => img?.isImage)
    .map(({ dataUrl, mediaType, path, name, size }) => ({
      dataUrl,
      mediaType: mediaType || 'image/png',
      path: path || '',
      name: name || '',
      size: size || 0,
    }))
  const fileAttachments = composerAttachments
    .filter(img => !img?.isImage)
    .map(({ name, size, path }) => ({
      name: name || t('agent.file'),
      size: size || 0,
      path: path || '',
    }))
  const queuedInputMessageId = isQueuedFlush ? tab._queuedInputMessageId : null
  const existingQueuedUserMsg = queuedInputMessageId
    ? tab.messages.find(m => m.id === queuedInputMessageId && isVisibleUserMessage(m))
    : null
  const userMsg = existingQueuedUserMsg || {
    id: nextMsgId(),
    role: 'user',
    text,
    content: buildUserContentBlocks(text, imageAttachments, fileAttachments),
    images: imageAttachments,
    files: fileAttachments,
  }
  if (!existingQueuedUserMsg) {
    if (tab._historyExpanded) compactTabHistoryToBase(tab)
    trimMessages(tab, true)
    tab.messages.push(userMsg)
    // 首条消息自动命名（已命名会话——扫描标题/历史恢复/手动改名——不覆盖）
    if (countVisibleUserMessages(tab.messages) === 1 && !tab._userRenamed && (!tab.name || tab.name === t('chat.newChat'))) {
      tab.name = text ? text.slice(0, 24) + (text.length > 24 ? '…' : '') : (fileAttachments.length ? fileAttachments.map(f => f.name).join(', ') : undefined)
    }
    touchChatUpdatedAt(tab)
    if (ownerProject?.chats) sortChatsByRecency(ownerProject.chats)
  }
  // 飞行锁 + 乐观 thinking：必须在 await 之前设置（与 codex 同因）
  if (profile.taskSurface) {
    prepareTaskStateForUserTurn(tab)
  }
  runtime.markTurnStarting(tab)

  // 主进程 images 形态：{ base64, mediaType }（CC 兼容 base64 blocks）
  const images = imageAttachments.map(({ dataUrl, mediaType }) => ({
    base64: imageDataUrlToBase64(dataUrl),
    mediaType: mediaType || 'image/png',
  })).filter(img => img.base64)
  if (!isQueuedFlush) {
    clearPendingImagesForScope(tab.id)
    if (activeTab.value?.id === tab.id) {
      inputText.value = ''
      if (inputEl.value) inputEl.value.value = ''
    }
    void sessionDraft.clearDraftForChat(tab)
    nextTick(() => {
      if (inputEl.value && activeTab.value?.id === tab.id) {
        textareaAutosize.resizeNow()
      }
    })
  }
  if (!Array.isArray(tab.inputHistory)) tab.inputHistory = []
  pushToHistory(text, tab.inputHistory)
  saveHistory({ immediate: true, force: true })
  smartScrollBottom()

  let sessionInstruction = null
  if (profile.capabilities?.sessionInstruction && typeof loadSessionInstructionForTab === 'function') {
    try {
      sessionInstruction = await loadSessionInstructionForTab(tab)
    } catch (_) {
      sessionInstruction = null
    }
  }

  const sendEffort = typeof effectiveEffortForTab === 'function' ? effectiveEffortForTab(tab) : String(tab.effort || '').trim()
  const rawPayload = {
    prompt: text,
    images,
    cwd: ownerProject?.cwd || '',
    sessionId: tab.sessionId,
    model: modelForTab(tab),
    [profile.query.runModeField]: runModeQueryValue(profile, tab.runMode),
    ...(sendEffort && profile.query.effortField ? { [profile.query.effortField]: sendEffort } : {}),
    ...(sessionInstruction ? { sessionInstruction } : {}),
    // resume 绑定（C1）：主进程内存 Map 重启后为空，每轮带上 tab.cliSessionId
    // 才能续聊原 CLI 会话（新会话首轮为空串 → 主进程 startThread）
    cliSessionId: tab.cliSessionId || '',
  }
  const payload = safeIpcPayload(rawPayload, profile.query.payloadLabel)
  let accepted = true
  let queryResult = null
  let queryError = ''
  try {
    queryResult = await invoke('agentQuery', payload)
    accepted = !queryResult || queryResult.accepted !== false
  } catch (e) {
    accepted = false
    queryError = String(e?.message || e || '')
  }
  if (!accepted) {
    // 清除乐观 thinking，再按拒绝类型决定排队或提示
    runtime.markIdle(tab)
    stopMetricsTimer()
    if (shouldQueueRejectedInput(queryResult)) {
      runtime.markQueued(tab, { text, messageId: userMsg.id })
      tab.metrics = {
        ...buildNewTurnMetrics(tab),
        sessionId: tab.sessionId,
        model: tab.model || tab.metrics?.model || defaultModel.value || '',
        thinking: false,
      }
      if (tab.id === activeChatId.value) {
        syncActiveMetricsFromTab(tab, {
          model: tab.model || tab.metrics?.model || defaultModel.value || '',
        })
      }
      saveHistory()
      return { status: 'queued' }
    }
    // 非 queueable 拒绝：保留用户消息，仅清理 thinking（避免消息消失体验）；
    // 但要在气泡上标明“未发送”——它看起来像一条已经发出去的消息，其实没有。
    // 标记写在会话数组里取出来的那一份上：入栈前的原始对象不经过响应式代理，改它这一行不会重新渲染。
    const storedMsg = tab.messages[tab.messages.indexOf(userMsg)] || userMsg
    storedMsg.notSent = true
    // 专用标记供历史水合排除这条本地气泡；它从未进入 CLI transcript，不能参与对位
    storedMsg[history.notAcceptedField] = true
    runtime.markIdle(tab)
    // D6：主进程对 CLI 缺失 / 版本不兼容回 { accepted:false, reason, error }，
    // 如实显示原因；没有可读原因时才沿用「会话正在运行」
    const rejection = profile.resolveSendRejection(queryResult, queryError)
    showSendConfigurationHint.value = tab.id === activeChatId.value && isConfigurationSendRejection(rejection)
    ElMessage.warning({
      message: rejection.busy
        ? t(profile.i18n.busy)
        : t(profile.i18n.sendRejected, { reason: rejection.detail }),
      showClose: true,
      duration: rejection.busy ? 5000 : 8000,
    })
    saveHistory()
    return { status: 'rejected', reason: rejection.reason || rejection.detail || '' }
  }
  // IPC 确认接受（AGENT_QUERY 立即返回 accepted）
  if (tab.id === activeChatId.value) showSendConfigurationHint.value = false
  if (queuedInputMessageId && tab._queuedInputMessageId === queuedInputMessageId) {
    tab._queuedInputMessageId = null
  }
  if (tab.thinking) {
    runtime.markTurnAccepted(tab, {
      ...buildNewTurnMetrics(tab),
      sessionId: tab.sessionId,
      model: tab.metrics?.model || tab.model || defaultModel.value || '',
      thinking: true,
    })
    if (tab.id === activeChatId.value) {
      syncActiveMetricsFromTab(tab, {
        model: tab.metrics?.model || tab.model || defaultModel.value || '',
      })
      startMetricsTimer(tab._thinkingStart)
    }
  }
  return { status: 'sent' }
}

function sendFromStatusBar(text) {
  inputText.value = String(text || '')
  if (inputEl.value) inputEl.value.value = inputText.value
  // 输入框内容已被整段替换，进行中的组字到此为止：否则 sendMessage 把这次发送当成「回车上屏」挡回
  isComposing.value = false
  sendMessage(inputText.value)
}

// ── 声明式扩展：模型弹窗、右侧工具栏、会话选项、任务页、计划总览、首次检查 ──
function buildProfileCtx(extra = {}) {
  const tab = activeTab.value
  return {
    tab,
    activeTab: tab,
    project: activeProject.value,
    defaults: providerDefaults.value,
    invoke,
    profile,
    panelCapabilities: panelCapabilities.value,
    t,
    ...extra,
  }
}

const modelPaletteCtrl = useModelPalette()
const modelPaletteVisible = modelPaletteCtrl.visible
const thinkingEnabled = ref(false)

async function refreshThinkingState() {
  if (!profile.thinking || !activeTab.value) {
    thinkingEnabled.value = false
    return
  }
  try {
    thinkingEnabled.value = Boolean(await profile.thinking.get(buildProfileCtx()))
  } catch (_) {
    thinkingEnabled.value = false
  }
}

async function toggleThinking(next) {
  if (!profile.thinking || !activeTab.value) return
  const value = typeof next === 'boolean' ? next : !thinkingEnabled.value
  const previous = thinkingEnabled.value
  thinkingEnabled.value = value
  try {
    const result = await profile.thinking.set(buildProfileCtx(), value)
    if (result === false || result?.ok === false) thinkingEnabled.value = previous
  } catch (_) {
    thinkingEnabled.value = previous
  }
}

function mapPaletteEffortOptions(options) {
  return (Array.isArray(options) ? options : []).map(option => {
    const item = typeof option === 'string' ? { id: option } : option
    const id = String(item?.id ?? '').trim()
    return {
      id,
      name: item?.name || id,
      labelKey: effortLabelKey(id, item?.labelKey || ''),
    }
  }).filter(effort => effort.id)
}

function paletteEffortsForModel(option) {
  const modelId = String(option?.id ?? '').trim()
  if (!modelId || option?.disabled === true || effortDecidedByServer.value) return undefined
  if (composerAuthState.value === 'account-ready' && typeof profile.getAccountEffortOptions === 'function') {
    const perAccount = profile.getAccountEffortOptions({
      defaults: providerDefaults.value,
      selectedModel: modelId,
    })
    return Array.isArray(perAccount) ? mapPaletteEffortOptions(perAccount) : undefined
  }
  if (composerAuthState.value || channelEffortOptions.value.length) return undefined
  if (typeof profile.getEffortRuntime === 'function') {
    const previewTab = activeTab.value
      ? { ...activeTab.value, model: modelId, _modelExplicit: true }
      : { model: modelId, _modelExplicit: true }
    const runtime = profile.getEffortRuntime({
      tab: previewTab,
      capabilities: panelCapabilities.value,
      defaults: providerDefaults.value,
    }) || {}
    if (Array.isArray(runtime.options) && runtime.options.length) {
      return mapPaletteEffortOptions(runtime.options)
    }
    if (profile.effort?.source === 'acp-runtime' && (activeTab.value?._sessionCapabilities || panelCapabilities.value) && Array.isArray(runtime.options)) {
      return mapPaletteEffortOptions(runtime.options)
    }
  }
  return undefined
}

const modelPaletteModels = computed(() => availableModelOptions.value.map(option => {
  const efforts = paletteEffortsForModel(option)
  return {
    id: String(option.id ?? ''),
    name: option.name || '',
    desc: option.desc || '',
    labelKey: option.labelKey || '',
    disabled: option.disabled === true,
    disabledLabel: option.disabledLabel || '',
    disabledLabelKey: option.disabledLabelKey || '',
    disabledTitle: option.disabledTitle || '',
    disabledTitleKey: option.disabledTitleKey || '',
    ...(Array.isArray(efforts) ? { efforts } : {}),
  }
}))

const modelPaletteEfforts = computed(() => mapPaletteEffortOptions(availableEffortOptions.value))

const modelPaletteEffortNoteKey = computed(() => {
  if (effortDecidedByServer.value) return profile.effort.apiKeyModeNote || ''
  if (accountEffortUnsupported.value) return profile.effort.accountUnsupportedNote || ''
  return ''
})

const modelPaletteEffortDisabled = computed(() => (
  !modelPaletteEfforts.value.length || effortDecidedByServer.value
))

const modelPaletteVersionHintKey = computed(() => {
  const raw = profile.modelPalette?.versionHintKey || profile.effort?.versionHintKey || ''
  return resolveModelPaletteVersionHintKey(profile, availableEffortOptions.value, raw)
})

function resolveModelPaletteVersionHintKey(profileValue, availableEfforts = [], rawKey = '') {
  const raw = rawKey || profileValue?.modelPalette?.versionHintKey || profileValue?.effort?.versionHintKey || ''
  if (typeof raw !== 'string' || !raw) return ''
  const gated = Array.isArray(profileValue?.effort?.gatedOptions) ? profileValue.effort.gatedOptions : []
  if (!gated.length) return raw
  const ids = new Set((Array.isArray(availableEfforts) ? availableEfforts : []).map(option => String(option?.id ?? '')))
  return gated.some(option => ids.has(String(option?.id ?? ''))) ? '' : raw
}

const modelPaletteDisabledReasonKey = computed(() => (
  availableModelOptions.value.length ? '' : modelSelectorPlaceholder.value
))

function effortDisplayLabel(effortId, options = availableEffortOptions.value) {
  const id = String(effortId ?? '')
  if (!id) return ''
  const option = (Array.isArray(options) ? options : []).find(item => String(item?.id ?? '') === id)
  const key = effortLabelKey(id, option?.labelKey || '')
  if (key) {
    try { return t(key) } catch (_) { return key }
  }
  return option?.name || id
}

const modelButtonModelText = computed(() => {
  if (!availableModelOptions.value.length) return modelSelectorPlaceholder.value
  const model = runtimeModelValue.value
  let base = ''
  if (model) base = shortModelName(model)
  else {
    const option = availableModelOptions.value.find(item => String(item.id ?? '') === String(model ?? ''))
    if (option?.labelKey) base = t(option.labelKey)
    else if (option?.name) base = option.name
  }
  return base || modelSelectorPlaceholder.value
})

const modelButtonEffortText = computed(() => {
  if (!availableModelOptions.value.length) return ''
  return effortDisplayLabel(activeTab.value?.effort || '')
})

const modelButtonLabel = computed(() => {
  const base = modelButtonModelText.value
  if (!availableModelOptions.value.length) return base
  const effortText = effortDisplayLabel(activeTab.value?.effort || '')
  return effortText ? `${base} · ${effortText}` : base
})

const modelButtonDisabled = computed(() => !activeTab.value || !availableModelOptions.value.length)

const modelPalettePayload = computed(() => ({
  titleKey: profile.modelPalette?.titleKey || 'agent.modelPaletteTitle',
  models: modelPaletteModels.value,
  currentModel: runtimeModelValue.value,
  efforts: modelPaletteEfforts.value,
  currentEffort: activeTab.value?.effort || '',
  effortDisabled: modelPaletteEffortDisabled.value,
  effortNoteKey: modelPaletteEffortNoteKey.value,
  versionHintKey: modelPaletteVersionHintKey.value,
  showThinking: Boolean(profile.modelPalette?.showThinking),
  thinking: thinkingEnabled.value,
  emptyKey: 'agent.composerNotConfigured',
  disabledReasonKey: modelPaletteDisabledReasonKey.value,
}))

const paletteHoveredModelId = ref('')

function onModelPaletteHover(modelId) {
  paletteHoveredModelId.value = String(modelId ?? '')
}

function openModelPalette() {
  if (!activeTab.value) return
  clampEffortToAvailable(activeTab.value)
  paletteHoveredModelId.value = String(runtimeModelValue.value || '')
  // Non-blocking: model command dispatch returns done immediately; the palette resolves later.
  void (async () => {
    await refreshThinkingState()
    const selection = await modelPaletteCtrl.open(modelPalettePayload.value)
    paletteHoveredModelId.value = ''
    if (!selection) return
    const tabAtConfirm = activeTab.value
    if (!tabAtConfirm) return
    const beforeModel = runtimeModelValue.value
    const beforeEffort = tabAtConfirm?.effort || ''
    const wasEffortExplicit = Boolean(tabAtConfirm?._effortExplicit)
    const modelChanged = selection.model !== undefined && selection.model !== null
      && String(selection.model) !== String(beforeModel ?? '')
    if (selection.model !== undefined && selection.model !== null) {
      await setModel(selection.model)
    }
    const effortBeforeSet = String(tabAtConfirm?.effort || '')
    if (selection.effort) {
      await setEffort(selection.effort)
    }
    const effortAppliedBySet = Boolean(selection.effort && String(tabAtConfirm?.effort || '') !== effortBeforeSet)
    // 若用户未主动更改档位（只是 onModelChange 回包短暂刷新了 tab.effort，随后被还原回原默认档位），保持非显式状态。
    if (effortAppliedBySet && !wasEffortExplicit && String(selection.effort) === String(beforeEffort)) {
      tabAtConfirm._effortExplicit = false
    }
    const clamped = clampEffortToAvailable(tabAtConfirm)
    if (modelChanged && !effortAppliedBySet && !clamped) {
      const options = availableEffortOptions.value
      const preferred = providerDefaults.value.thoughtLevel || providerDefaults.value.effort || profile.effort.default || ''
      const desired = resolveFallbackEffortId(selection.effort || beforeEffort, options, preferred)
      if (desired) {
        tabAtConfirm.effort = desired
        await profile.onEffortChange?.({ tab: tabAtConfirm, effort: desired, invoke })
        saveHistory()
      }
    }
    announceModelSelection(tabAtConfirm, { beforeModel, beforeEffort, selection })
  })()
}

function onModelPaletteEffortChange(effortId) {
  const tab = activeTab.value
  if (!tab || !effortId) return
  // 悬停预览尚未确认的其它模型时，滑块改动只随模型确认一并提交（取消弹窗不污染当前模型档位）。
  if (paletteHoveredModelId.value && String(paletteHoveredModelId.value) !== String(runtimeModelValue.value || '')) {
    return
  }
  const previous = String(tab.effort || '')
  setEffort(effortId)
  if (String(tab.effort || '') !== String(effortId) || String(effortId) === previous) return
  const label = effortDisplayLabel(effortId)
  ElMessage.info({
    message: label ? `${t('agent.thinkingEffort')} · ${label}` : t('agent.thinkingEffort'),
    duration: 1600,
  })
}

function announceModelSelection(tab, { beforeModel = '', beforeEffort = '', selection = null } = {}) {
  if (!tab || !selection) return
  const modelChanged = selection.model !== undefined && selection.model !== null
    && String(selection.model) !== String(beforeModel ?? '')
  const effortChanged = Boolean(tab.effort)
    && String(tab.effort) !== String(beforeEffort ?? '')
  if (!modelChanged && !effortChanged) return
  const modelId = selection.model ? selection.model : (runtimeModelValue.value || tab.model || '')
  const modelLabel = shortModelName(modelId) || String(modelId || '')
  const effortText = effortDisplayLabel(tab.effort || selection.effort || '')
  let text = t('agent.switchedModel', { label: profile.title, model: modelLabel })
  if (effortText) text += t('agent.switchedModelEffort', { effort: effortText })
  if (Boolean(tab.thinking || tab._awaitingDone)) text += t('agent.switchedModelNextTurn')
  pushTabMessage(tab, { id: nextMsgId(), role: 'system', text })
  smartScrollToBottom(tab.id)
  saveHistory()
}

function onModelPaletteConfirm(selection) {
  modelPaletteCtrl.confirm(selection)
}

function onModelPaletteCancel() {
  modelPaletteCtrl.cancel()
}

// 运行模式：自定义下拉菜单（不用原生 select），仅在 profile 声明 toolbar.runMode 且存在运行时选项时渲染。
const runModeMenuOpen = ref(false)
const showRunModeControl = computed(() => {
  const enabled = profile.toolbar ? Boolean(profile.toolbar.runMode) : (profile.runModes || []).length > 0
  return enabled && availableRunModes.value.length > 0
})
const currentRunModeId = computed(() => {
  const modes = availableRunModes.value
  if (!modes.length) return ''
  return resolveRunMode(profile, activeTab.value?.runMode)?.id || modes[0].id
})
const currentRunModeLabel = computed(() => {
  const mode = availableRunModes.value.find(item => item.id === currentRunModeId.value)
    || resolveRunMode(profile, activeTab.value?.runMode)
  return mode?.labelKey ? t(mode.labelKey) : ''
})
function runModeOptionTitle(mode) {
  if (!mode) return t('agent.execMode')
  const label = mode.labelKey ? t(mode.labelKey) : ''
  const detail = mode.descriptionKey ? t(mode.descriptionKey) : ''
  return detail ? `${label} — ${detail}` : label
}
const currentRunModeTitle = computed(() => {
  const label = t('agent.execMode')
  if (!currentRunModeId.value) return label
  const mode = availableRunModes.value.find(item => item.id === currentRunModeId.value)
  const detail = runModeOptionTitle(mode)
  return `${label}: ${detail || currentRunModeLabel.value}`
})
function selectRunMode(modeId) {
  setRunMode(modeId)
  runModeMenuOpen.value = false
}

// 会话选项弹层：按 profile.sessionControls 的声明解析视图数据；变更走 provider 的 set()。
const sessionOptionsVisible = ref(false)
const sessionControlsView = ref([])

// 额度与订阅浮层：按 profile.ipc.queryQuota 声明门控；纯按需触发（P0/P1 切会话零自动请求）。
const hasQuotaSupport = computed(() => hasProfileIpc(profile.ipc, 'queryQuota'))
const quotaPopoverVisible = ref(false)
const quotaLoading = ref(false)
const quotaSnapshot = ref(null)
let quotaRequestSeq = 0
// 查额度要用「当前会话模型」：Claude Code / Codex 的会话级模型只存在 tab / 运行时里，不会改写主进程
// 渠道默认 rt.model。漏传时 codingplan_v1 多供应商池会按渠道默认模型（或空串）命中别的套餐池（串台）。
const quotaQueryModel = computed(() => String(runtimeModelValue.value || activeTab.value?.model || '').trim())

function resetQuotaOnProviderChange() {
  quotaRequestSeq += 1
  quotaSnapshot.value = null
  quotaLoading.value = false
  if (quotaPopoverVisible.value) void refreshQuota({ force: true })
}

async function refreshQuota({ force = false } = {}) {
  if (!hasQuotaSupport.value) return null
  const seq = ++quotaRequestSeq
  quotaLoading.value = true
  try {
    const res = await invoke('queryQuota', { force: Boolean(force), model: quotaQueryModel.value })
    if (seq === quotaRequestSeq && res && typeof res === 'object') {
      quotaSnapshot.value = res
    }
    return res
  } catch (err) {
    if (seq === quotaRequestSeq) {
      quotaSnapshot.value = {
        ok: false,
        kind: 'error',
        reason: 'network_error',
        error: String(err?.message || err || '').slice(0, 160),
        queriedAt: Date.now(),
      }
    }
    return null
  } finally {
    if (seq === quotaRequestSeq) quotaLoading.value = false
  }
}

// 切换会话模型（或切到模型不同的会话）：旧快照属于另一个套餐池，立即作废（序号 +1，在途旧响应作废）；
// 同一会话内切模型且浮层打开时按新模型自动刷新，浮层关闭时零自动请求。切会话引发的模型变化同样不自动
// 请求（浮层随后会被会话切换关闭）——严守 P0/P1 切会话零网络开销契约。
watch([quotaQueryModel, () => activeTab.value?.id || ''], ([nextModel, tabId], [prevModel, prevTabId]) => {
  if (nextModel === prevModel) return
  quotaRequestSeq += 1
  quotaSnapshot.value = null
  quotaLoading.value = false
  const sessionSwitched = tabId !== prevTabId
  if (quotaPopoverVisible.value && !sessionSwitched) void refreshQuota({ force: false })
})

async function openQuotaPopover() {
  if (!hasQuotaSupport.value || !activeTab.value) return
  sessionOptionsVisible.value = false
  runModeMenuOpen.value = false
  quotaPopoverVisible.value = true
  await refreshQuota({ force: false })
}

function toggleQuotaPopover() {
  if (quotaPopoverVisible.value) {
    quotaPopoverVisible.value = false
    return
  }
  void openQuotaPopover()
}

function onQuotaOpenSettings() {
  quotaPopoverVisible.value = false
  openSettings()
}

function refreshSessionControls() {
  const specs = profile.sessionControls?.controls || []
  if (!specs.length) {
    sessionControlsView.value = []
    return
  }
  const ctx = buildProfileCtx()
  sessionControlsView.value = specs.map(spec => {
    let value = null
    let labelKey = ''
    try {
      value = spec.get ? spec.get(ctx) : null
    } catch (_) {
      value = null
    }
    if (value && typeof value === 'object' && ('value' in value || 'labelKey' in value)) {
      labelKey = typeof value.labelKey === 'string' ? value.labelKey : ''
      value = value.value
    }
    const options = Array.isArray(spec.options)
      ? spec.options.filter(option => {
          if (!option) return false
          if (typeof option.visible === 'function') {
            try {
              return Boolean(option.visible(ctx, value))
            } catch (_) {
              return false
            }
          }
          return option.visible !== false
        }).map(option => ({ id: option.id, labelKey: option.labelKey }))
      : []
    if (spec.kind === 'readonly' && !labelKey) {
      if (typeof spec.valueLabelKey === 'function') {
        try {
          labelKey = spec.valueLabelKey(value, ctx) || ''
        } catch (_) {}
      } else if (spec.valueLabelKeys && typeof spec.valueLabelKeys === 'object') {
        labelKey = spec.valueLabelKeys[String(value)] || ''
      } else if (Array.isArray(spec.options)) {
        const found = spec.options.find(option => option && option.id === value)
        labelKey = found?.labelKey || ''
      } else if (typeof value === 'string' && /^(settings|agent|common)\.[A-Za-z0-9_.]+$/.test(value)) {
        labelKey = value
      }
    }
    let valueLabelKey = ''
    if (spec.kind === 'readonly') {
      if (typeof spec.valueLabelKey === 'string') valueLabelKey = spec.valueLabelKey
      else valueLabelKey = labelKey
    }
    return {
      id: spec.id,
      kind: spec.kind,
      labelKey: spec.labelKey,
      hintKey: spec.hintKey || '',
      value,
      options,
      valueLabelKey,
      disabled: !activeTab.value || !composerAssistEnabled.value,
    }
  })
}

const availableSessionControls = computed(() => (
  profile.sessionControls?.controls?.length ? sessionControlsView.value : []
))
const sessionOptionsDisabled = computed(() => !activeTab.value || !composerAssistEnabled.value)

async function onSessionControlUpdate({ id, value } = {}) {
  const spec = (profile.sessionControls?.controls || []).find(control => control.id === id)
  if (!spec || typeof spec.set !== 'function') return
  let result
  try {
    result = await spec.set(buildProfileCtx(), value)
  } catch (_) {
    return
  }
  if (result === false || result?.ok === false) return
  refreshSessionControls()
  saveHistory()
}

// 计划总览（profile.planOverview）
const currentPlanOverview = computed(() => {
  if (!profile.planOverview?.enabled || typeof profile.planOverview.derive !== 'function') return null
  if (!activeTab.value) return null
  try {
    return profile.planOverview.derive(activeTab.value, buildProfileCtx()) || null
  } catch (_) {
    return null
  }
})
function dismissPlanOverview(payload) {
  if (typeof profile.planOverview?.dismiss !== 'function' || !activeTab.value) return
  try {
    profile.planOverview.dismiss(activeTab.value, buildProfileCtx({ messageId: payload }))
  } catch (_) {}
}

// 首次使用检查（profile.firstUseCheck）
async function runFirstUseCheck() {
  if (!profile.firstUseCheck?.run) return
  try {
    await profile.firstUseCheck.run({
      ...buildProfileCtx(),
      confirm: (...args) => confirmDialogRef.value?.open?.(...args),
    })
  } catch (_) {}
}

// 状态栏与 TopDock 共用同一份四家后台任务投影，数量和点击目标始终一致。
const statusBarBackgroundTaskCount = computed(() => backgroundTasks.value.length)

// 会话指令（A2 useSessionInstruction）
const sessionInstructionState = useSessionInstruction({
  getActiveTab: () => activeTab.value,
  getTab: () => activeTab.value,
  getActiveChat: () => activeTab.value,
  invoke,
  t,
  profile,
})
const {
  activeSessionInstructionEnabled,
  refreshActiveSessionInstructionState,
  setActiveSessionInstructionEnabled,
  loadSessionInstructionForTab,
} = sessionInstructionState

const managePluginsRef = ref(null)
const manageSkillsRef = ref(null)
const sessionInstructionDialogRef = ref(null)

function openSessionInstructionDialog() {
  if (!profile.capabilities?.sessionInstruction) return
  sessionInstructionDialogRef.value?.open?.(activeTab.value?.sessionId || '')
}

const plusMenuEntries = computed(() => {
  const entries = profile.entries || {}
  const list = []
  if (entries.plugins?.apiPrefix) list.push({ id: 'plugins', labelKey: 'agent.plugins' })
  if (entries.skills?.apiPrefix) list.push({ id: 'skills', labelKey: 'agent.skills' })
  if (entries.sessionInstruction && profile.capabilities?.sessionInstruction) {
    list.push({
      id: 'sessionInstruction',
      labelKey: 'agent.sessionInstruction',
      toggle: {
        checked: Boolean(activeSessionInstructionEnabled?.value),
        titleOnKey: 'agent.sessionInstructionActive',
        titleOffKey: 'agent.sessionInstructionInactive',
      },
    })
  }
  return list
})

function onPlusMenuAction(id) {
  if (id === 'plugins') managePluginsRef.value?.open?.()
  else if (id === 'skills') manageSkillsRef.value?.open?.()
  else if (id === 'sessionInstruction') openSessionInstructionDialog()
}

async function onPlusMenuToggle(id, next) {
  if (id !== 'sessionInstruction') return
  if (typeof setActiveSessionInstructionEnabled === 'function') {
    await setActiveSessionInstructionEnabled(Boolean(next))
  }
}

async function onCommandsChanged() {
  if (typeof profile.refreshSlashCommands === 'function') {
    try {
      await profile.refreshSlashCommands(buildProfileCtx())
    } catch (_) {}
  }
  if (typeof refreshComposerCommands === 'function') {
    try {
      await refreshComposerCommands()
    } catch (_) {}
  }
}

let refreshComposerCommands = null

async function respondPermission(message, allow) {
  if (!message || message.status !== 'pending' || !message.requestId || !message.chatKey) return
  const optionId = allow ? 'allow' : 'deny'
  if (message.permissionOptions?.length
    && !message.permissionOptions.some(option => option.optionId === optionId)) return
  const requestId = message.requestId
  message.status = allow ? 'running' : 'error'
  message.requestId = ''
  message.permissionOptions = []
  if (!allow) message.toolError = t('system.permissionDenied')
  let result = null
  try {
    result = await invoke('respondPermission', {
      sessionId: message.chatKey,
      runId: message.permissionRunId || '',
      requestId,
      optionId,
    })
  } catch (_) {}
  if (!result?.ok) {
    message.status = 'error'
    message.requestId = ''
    message.permissionOptions = []
  }
  saveHistory()
}

async function abortSession() {
  const tab = activeTab.value
  if (!tab) return
  if (tab._queuedInput) tab._queuedInput = ''
  if (tab._queuedInputMessageId) tab._queuedInputMessageId = null
  // 立即隐藏停止按钮；_awaitingDone 挡住 sendMessage 直到 AGENT_DONE 释放
  runtime.markAbortRequested(tab)
  stopMetricsTimer()
  let abortResult = null
  try {
    abortResult = await invoke('agentAbort', tab.sessionId)
  } catch (_) {
    // abort 失败不阻塞状态清理
  }
  // 主进程里这个 run 已经不在了（比如窗口重载后没收到 AGENT_DONE，界面还停在运行中）：不会再有
  // AGENT_DONE 来解锁，标签页会一直锁在收尾中——直接回到空闲。already_aborting 不动：done 马上就到
  if (abortResult?.reason === 'not_running') runtime.markIdle(tab)
  saveHistory()
}

// ── `/` 命令与 `@` 文件引用（ui-contract §3.3：命令菜单只列 CLI 报告过的命令）──
// 命令清单的两个来源，都由 profile 说明：
//   1. 当前会话自己拿到的清单（AGY：会话能力数据里的 availableCommands；WB：每轮启动消息里的 slash_commands）；
//   2. 本面板同一项目下其它会话已报告过的清单（缓存），让尚未开始的新会话也有菜单；
//   3. profile.loadSlashCommands：新会话在第一条消息之前的只读探测（AGY 临时 ACP 会话，不发提示词）。
// 三个来源都没有内容时不显示 `/` 按钮；这里不内置任何命令。
const panelSlashCommands = ref({ key: '', signature: '', list: [] })
const slashLoading = ref(false)
const slashProbedKeys = new Set()
function slashCommandsKey(project = activeProject.value) {
  return `${profile.agentKey}\u0000${project?.cwd || ''}`
}
function slashCommandsSignature(list) {
  return list.map(item => `${item.cmd}\u0001${item.desc}\u0001${item.input}`).join('\u0002')
}
const slashCommands = computed(() => {
  const own = profile.getSessionSlashCommands?.({ tab: activeTab.value }) || []
  if (own.length) return own
  const cached = panelSlashCommands.value
  return cached.key === slashCommandsKey() ? cached.list : []
})
watch(slashCommands, list => {
  if (!list.length) return
  const key = slashCommandsKey()
  const signature = slashCommandsSignature(list)
  const cached = panelSlashCommands.value
  if (cached.key === key && cached.signature === signature) return
  panelSlashCommands.value = { key, signature, list }
})
async function loadPanelSlashCommands() {
  if (!profile.loadSlashCommands) return
  const project = activeProject.value
  const tab = activeTab.value
  if (!project?.cwdLocked || !project.cwd || !tab) return
  if (slashCommands.value.length) return
  // 与模型 / 档位的面板级探测同一规则：只在 API 渠道模式下探测，账号模式不探测。
  if (!canProbeCapabilities.value) return
  const key = slashCommandsKey(project)
  if (slashProbedKeys.has(key)) return
  slashProbedKeys.add(key)
  slashLoading.value = Boolean(profile.slashPopup?.loading)
  try {
    const list = await profile.loadSlashCommands({ cwd: project.cwd, tab, invoke })
    if (!Array.isArray(list) || !list.length) return
    panelSlashCommands.value = { key, signature: slashCommandsSignature(list), list }
  } catch (_) {
    // 探测失败：没有清单就不显示命令按钮，不弹提示。
  } finally {
    slashLoading.value = false
  }
}
watch(
  [() => activeProject.value?.cwd, () => activeProject.value?.cwdLocked, activeChatId, canProbeCapabilities],
  () => { void loadPanelSlashCommands() },
  { immediate: true },
)

const composerCommands = useComposerCommands({
  profile,
  getCliCommands: () => slashCommands.value,
  getActiveTab: () => activeTab.value,
  getActiveProject: () => activeProject.value,
  openModelPalette,
  openQuotaPopover,
  openSideAsk: openSideAskFromCommand,
  invoke,
  message: ElMessage,
  t,
  saveHistory,
  getCtx: () => buildProfileCtx(),
})
const {
  mergedCommands,
  execute: executeComposerCommand,
  isLocalCommand,
} = composerCommands
refreshComposerCommands = typeof composerCommands?.refresh === 'function' ? composerCommands.refresh : null

const composerAssistEnabled = computed(() => Boolean(
  activeProject.value?.cwdLocked
  && activeTab.value
  && !runtime.isTurnLocked(activeTab.value)
  && !isActiveTabHistoryDeferred.value
))
const inputUsableForSlash = computed(() => Boolean(
  activeTab.value && !composerAuthState.value && !isActiveTabHistoryDeferred.value
))
function setComposerText(text, caret) {
  const str = typeof text === 'string' ? text : ''
  lastInputSyncedValue = str
  inputText.value = str
  syncTextareaDomValue(str)
  nextTick(() => {
    const el = inputEl.value
    if (!el) return
    el.focus()
    const position = Number.isInteger(caret) ? caret : str.length
    el.setSelectionRange(position, position)
    textareaAutosize.resizeNow()
  })
}
const {
  slashSuggestions,
  slashIdx,
  mentionSuggestions,
  mentionIdx,
  mentionFlatMode,
  onInput: onComposerAssistInput,
  onKeydown: onComposerAssistKeydown,
  applySlash: applySlashFromAssist,
  triggerSlash: openSlashMenu,
  applyMention,
  triggerMention: insertMention,
  toggleMentionFlatMode,
  clear: clearComposerAssist,
} = useComposerAssist({
  commands: mergedCommands,
  getText: () => inputText.value || '',
  setText: setComposerText,
  getCaret: () => inputEl.value?.selectionStart,
  getCwd: () => activeProject.value?.cwd || '',
  canAssist: () => composerAssistEnabled.value,
  onImmediateCommand: (item) => {
    const bare = String(item?.cmd || '').replace(/^\/+/, '')
    if (bare === 'model') {
      clearComposerAssist()
      void openModelPalette()
    } else if (bare === 'quota') {
      clearComposerAssist()
      void openQuotaPopover()
    }
  },
})
function applySlash(item) {
  if (!item?.cmd) return
  const bare = String(item.cmd).replace(/^\/+/, '')
  // 公共 model / quota 命令：打开对应弹窗/浮层，不插入文本、不发送给 CLI；保留输入框里的草稿。
  if (bare === 'model') {
    clearComposerAssist()
    void openModelPalette()
    return
  }
  if (bare === 'quota') {
    clearComposerAssist()
    void openQuotaPopover()
    return
  }
  applySlashFromAssist(item)
}
function onComposerInput(event) {
  if (isComposing.value || event?.isComposing) return
  const nextVal = typeof event?.target?.value === 'string'
    ? event.target.value
    : (inputEl.value?.value ?? '')
  lastInputSyncedValue = nextVal
  if (inputText.value !== nextVal) inputText.value = nextVal
  textareaAutosize.scheduleResize()
  onComposerAssistInput(event)
}
function triggerMention() {
  if (!composerAssistEnabled.value) return
  insertMention()
}
function triggerSlash() {
  if (!composerAssistEnabled.value || !inputUsableForSlash.value) return
  openSlashMenu()
}
// ── 单独问（UI 化 /btw）与「填入项目」闭环 ──
const activeLinkedSideAsk = computed(() => {
  void sideAskLinkTick.value
  const key = activeTab.value?.sessionId || activeTab.value?.id || ''
  return key ? getLinkedSideAskThread(key) : null
})

function onSideAskFromSelection(selectedText) {
  const clean = String(selectedText || '').trim()
  if (!clean) return
  sideAskQuote.value = clean
  codehubInputDock?.setMode?.('side_ask')
  nextTick(() => sideAskComposerRef.value?.focus?.())
}

function onNewSideAskTopic() {
  const key = activeTab.value?.sessionId || activeTab.value?.id || ''
  if (key) {
    clearLinkedSideAskThread(key)
    sideAskLinkTick.value += 1
  }
  nextTick(() => sideAskComposerRef.value?.focus?.())
}

function dispatchCurrentSideAsk({ question = '', quote = '', images = [], forceNewThread = false } = {}) {
  const tab = activeTab.value
  const project = activeProject.value
  if (!tab) return
  const { sourceMeta, snapshotText } = extractProjectContextSnapshot({
    agentKey: profile.agentKey,
    project,
    tab,
  })
  const defaults = providerDefaults.value || {}
  const isAccountMode = defaults.authMode === 'account' || defaults.source === 'account'
  const preferredProviderId = !isAccountMode ? String(defaults.providerId || '').trim() : ''
  const preferredProvider = String(profile.provider || profile.agentKey || '').trim()
  const preferredModel = !isAccountMode ? String(tab.model || defaultModel.value || defaults.model || '').trim() : ''

  dispatchSideAskRequest({
    chatKey: tab.sessionId || tab.id || '',
    forceNewThread,
    question,
    quote,
    images,
    sourceMeta,
    contextSnapshot: snapshotText,
    preferredProviderId,
    preferredProvider,
    preferredModel,
  })
  sideAskQuote.value = ''
  sideAskLinkTick.value += 1
}

function onSendSideAsk({ question, quote, images } = {}) {
  dispatchCurrentSideAsk({ question, quote, images })
}

function openSideAskFromCommand({ text = '' } = {}) {
  const trimmed = String(text || '').trim()
  if (!trimmed) {
    codehubInputDock?.setMode?.('side_ask')
    nextTick(() => sideAskComposerRef.value?.focus?.())
    return
  }
  dispatchCurrentSideAsk({ question: trimmed })
}

function applyProjectInsertPayload(payload) {
  const cleanText = String(payload?.text || '').trim()
  if (!cleanText) return false
  const target = {
    agentKey: profile.agentKey,
    projectId: activeProject.value?.id || '',
    cwd: activeProject.value?.cwd || '',
    chatId: activeTab.value?.id || '',
    chatKey: activeTab.value?.sessionId || '',
  }
  if (!matchesProjectInsertTarget(payload?.sourceMeta, target)) return false
  if (!activeTab.value) return false

  codehubInputDock?.setMode?.('chat')
  const existing = String(inputEl.value?.value ?? inputText.value ?? '').trim()
  const merged = existing ? `${existing}\n\n${cleanText}` : cleanText
  setComposerText(merged)
  void persistActiveInputDraftAsync()
  return true
}

function drainPendingProjectInsert() {
  if (!isPanelActive.value || !activeTab.value) return
  const target = {
    agentKey: profile.agentKey,
    projectId: activeProject.value?.id || '',
    cwd: activeProject.value?.cwd || '',
    chatId: activeTab.value?.id || '',
    chatKey: activeTab.value?.sessionId || '',
  }
  const pending = consumePendingProjectInsert(target)
  if (pending) applyProjectInsertPayload(pending)
}

function onInsertToProjectEvent(event) {
  const detail = event?.detail
  if (!detail) return
  const target = {
    agentKey: profile.agentKey,
    projectId: activeProject.value?.id || '',
    cwd: activeProject.value?.cwd || '',
    chatId: activeTab.value?.id || '',
    chatKey: activeTab.value?.sessionId || '',
  }
  if (!matchesProjectInsertTarget(detail.sourceMeta, target)) return
  // 若目标面板当前激活且匹配则立即消费；否则留待面板激活/切会话后 drain
  if (isPanelActive.value && activeTab.value) {
    const consumed = consumePendingProjectInsert(target) || detail
    applyProjectInsertPayload(consumed)
  }
}

onMounted(() => {
  if (typeof window !== 'undefined') {
    window.addEventListener(INSERT_TO_PROJECT_EVENT, onInsertToProjectEvent)
  }
  nextTick(drainPendingProjectInsert)
})
onBeforeUnmount(() => {
  if (typeof window !== 'undefined') {
    window.removeEventListener(INSERT_TO_PROJECT_EVENT, onInsertToProjectEvent)
  }
})
watch([isPanelActive, activeChatId], ([active]) => {
  if (active) nextTick(drainPendingProjectInsert)
})

// 切换会话 / 项目、清空输入框时关闭两个弹层。
watch([activeChatId, () => activeProject.value?.cwd], () => {
  clearComposerAssist()
  sideAskQuote.value = ''
  if (typeof refreshPanelCapabilities === 'function') void refreshPanelCapabilities()
})
watch(inputText, value => { if (!value) clearComposerAssist() })
// 会话选项的视图数据随会话 / 配置 / 可用状态刷新（此时 composerAssistEnabled 已声明）。
watch(
  [() => activeTab.value?.id, providerDefaults, () => composerAssistEnabled.value],
  () => { refreshSessionControls() },
  { immediate: true },
)
watch(sessionOptionsVisible, visible => {
  if (visible) refreshSessionControls()
})
watch(providerDefaults, () => {
  void refreshThinkingState()
  refreshSessionControls()
  // 渠道 / 账号模式 / 登录态变化后，为尚无会话能力的当前 tab 补齐面板级能力（AGY 的 ACP 模型清单）。
  if (typeof refreshPanelCapabilities === 'function') void refreshPanelCapabilities()
})
watch(accountLoginState, () => {
  if (typeof refreshPanelCapabilities === 'function') void refreshPanelCapabilities()
})
// Model switch / catalog arrival / active tab change can all narrow the real effort levels. Clamp the
// session's current level as soon as the offered list changes so an unsupported value is never sent.
watch(
  [
    () => activeTab.value?.id || '',
    providerDefaults,
    () => availableEffortOptions.value.map(option => String(option?.id ?? '')).join('\u0000'),
  ],
  () => { clampEffortToAvailable(activeTab.value) },
  { immediate: true },
)
watch(() => activeTab.value?.id, () => {
  sessionOptionsVisible.value = false
  quotaPopoverVisible.value = false
  runModeMenuOpen.value = false
  void refreshThinkingState()
  if (typeof refreshActiveSessionInstructionState === 'function') {
    void refreshActiveSessionInstructionState()
  }
})

// IME
function onCompositionStart() { isComposing.value = true }
function onCompositionEnd() {
  isComposing.value = false
  flushCompositionWaitingQueuedInput()
}
function onComposerCompositionEnd(event) {
  onCompositionEnd()
  const nextVal = typeof event?.target?.value === 'string'
    ? event.target.value
    : (inputEl.value?.value ?? '')
  lastInputSyncedValue = nextVal
  if (inputText.value !== nextVal) inputText.value = nextVal
  onComposerAssistInput(event)
  textareaAutosize.scheduleResize()
}
function onKeydown(e) {
  if (e?.isComposing || isComposing.value) return
  // 命令 / 文件提示先于输入历史接管 ↑↓、Tab / Enter、Esc。
  if (onComposerAssistKeydown(e)) return
  const tab = activeTab.value
  if (tab && !Array.isArray(tab.inputHistory)) tab.inputHistory = []
  if (tab && handleHistoryKeydown(e, inputEl.value, tab.inputHistory, (val) => { inputText.value = val })) return
  if (shouldTriggerSendOnKeydown(e, appPrefs.sendShortcut)) { e.preventDefault(); sendMessage() }
}

// ── metrics（仅推送：AGENT_METRICS；无查询 IPC） ──
// 一份载荷 → 并进 tab.metrics 的增量，走公共件 metricsSnapshot（阶段 3，K.3.1）：进快照的附加键与派生规则
// 由各家的 panelProfile 在 profile.metrics.adapter 里声明，共用壳自己不知道是哪一家。
// 等效判定与 adapter 同源：公共 15 键加有读者的附加键（两家现在都没有）。
const {
  metricsLiveDurationMs,
  buildNewTurnMetrics,
  syncTimerForTab: syncMetricsTimerForActiveTabRecord,
  syncActiveMetricsFromTab,
  applyMetricsToTab,
  stopMetricsTimer,
  startMetricsTimer,
} = useAgentMetricsController({
  mergeMetrics: mergeAgentMetrics,
  areMetricsEquivalent: profile.metrics.adapter.areEquivalent,
  manageTimer: false,
})

// 页脚（阶段 3，K.3.2）：终值来源由这一家的 adapter 声明（profile.metrics.adapter），共用壳自己不知道是哪一家。
// 一份终值载荷 → pickTurnTokens 按来源判定取六个字段（不是终值来源时 null）。
// 只挂到这一轮已有的最后一条助手消息上，不新建空消息：回合进行中第一条 usage_update 终值到达时助手消息可能还没出现
// （真实录制里第 1 轮实测），新建的空消息会留下一个只有页脚的空气泡。没有助手消息时不挂，等后续终值（prompt_result）
// 在助手消息出现后再挂。
function syncFooterTurnTokens(tab, payload, { replace = false, merge = false } = {}) {
  if (!tab) return false
  const turnTokens = profile.metrics.adapter.pickTurnTokens(payload)
  if (!hasMeaningfulTurnTokens(turnTokens)) return false
  return attachTurnTokensToLastRenderableMessage(tab.messages || [], turnTokens, {
    replace,
    merge,
  })
}

const statusBarMetrics = computed(() => {
  const tab = activeTab.value
  return buildStatusBarMetricsView(tab, {
    model: tab?.model || tab?.metrics?.model || '',
  })
})

function syncMetricsTimerForActiveTab() {
  syncMetricsTimerForActiveTabRecord(activeTab.value)
}

function onMetricsUpdate(data) {
  if (!data?.sessionId) return
  const tab = projects.value.flatMap(p => p.chats || []).find(c => c.sessionId === data.sessionId)
  if (!tab) return
  // 载荷里没有的字段（thinking、上下文、时长……）不出现在增量里，保持 tab.metrics 的原值，不写成 0。
  const { increment: metricsPayload, thinking: metricsThinking } = profile.metrics.adapter.project(data)
  applyMetricsToTab(tab, metricsPayload)
  // 这一轮实际用的型号记在 metrics 里。会话在输入框里选了型号时（_modelExplicit），选的那个留给下一次发送：
  // 运行中这一轮报上来的型号不能把它盖掉（ui-contract §3.2：会话运行中不重置显式模型选择）。
  if (data.model && !profile.getModelRuntime && !tab._modelExplicit) tab.model = data.model
  if (typeof metricsThinking === 'boolean') {
    runtime.applyMetrics(tab, { ...data, thinking: metricsThinking })
  }
  // 页脚（阶段 3，K.3.2）：终值来源由这一家的 adapter 声明。终值 push 先于 turn.completed 到达，那时会话还在运行
  // （tab.thinking 仍为 true），所以终值一到就挂到这一轮最后一条助手消息上，不再等回合结束——共用壳两家的页脚
  // 因此在真实应用里一直是空的（K.3.2 第 4 步修）。prompt_result 顶替已经挂上的页脚
  // （K.7 第 4 条，final-override）；其余终值只在还没有页脚时挂，重复的终值样本不覆盖。
  const footerRank = profile.metrics.adapter.finalRank(data)
  if (footerRank) {
    syncFooterTurnTokens(tab, data, {
      replace: footerRank === 'final-override',
      merge: footerRank === 'final-merge',
    })
  }
  if (tab.id === activeChatId.value) {
    syncMetricsTimerForActiveTabRecord(tab)
    syncActiveMetricsFromTab(tab, {
      model: tab.model || tab.metrics?.model || '',
    })
  }
}

// Refs
const apiSettingRef = ref(null)

// 同步草稿：切换 chat 时持久化旧 chat / 加载新 chat
watch(
  () => activeTab.value?.id || '',
  (id, oldId) => {
    showSendConfigurationHint.value = false
    void sessionDraft.persistDraftForChat(findChatById(oldId), inputText.value)
    const tab = activeTab.value
    void sessionDraft.loadDraftForChat(tab).finally(() => {
      nextTick(() => textareaAutosize.resizeNow())
    })
    resetHistory()
  },
  { immediate: true }
)

// 活跃 tab 运行态变化 → metrics 计时器与状态栏同步
watch(
  () => ({
    id: activeTab.value?.id || '',
    sessionId: activeTab.value?.sessionId || '',
    thinking: Boolean(activeTab.value?.thinking),
    thinkingStart: activeTab.value?._thinkingStart || 0,
  }),
  () => {
    const tab = activeTab.value
    syncMetricsTimerForActiveTab()
    syncActiveMetricsFromTab(tab, {
      model: tab?.model || tab?.metrics?.model || defaultModel.value || '',
    })
  },
  { immediate: true }
)

watch(inputText, () => {
  const str = typeof inputText.value === 'string' ? inputText.value : ''
  const fromUserInput = Boolean(inputEl.value && inputEl.value.value === str && str === lastInputSyncedValue)
  if (!fromUserInput) {
    lastInputSyncedValue = str
    syncTextareaDomValue(str)
    nextTick(() => textareaAutosize.scheduleResize())
  }
  if (!activeTab.value) return
  sessionDraft.scheduleActiveDraftPersist()
})

const canSend = computed(() => {
  if (!activeProject.value?.cwdLocked || !activeTab.value) return false
  if (typeof isActiveTabHistoryDeferred !== 'undefined' && isActiveTabHistoryDeferred.value) return false
  return Boolean((inputText.value || '').trim() || pendingImages.value.length || voiceDictation.isListening.value)
})

function isReadingExpandedHistory(tab) {
  if (!tab?._historyExpanded) return false
  if (tab.id === activeChatId.value && showScrollBottomBtn.value) return true
  return getSavedChatScroll(tab.id)?.atBottom === false
}

function trimMessagesIfHighWater(tab) {
  if (!tab || !Array.isArray(tab.messages)) return
  const isBackground = !isPanelActive.value || tab.id !== activeChatId.value
  const isPinnedToBottom = !showScrollBottomBtn.value
  const readingExpanded = isReadingExpandedHistory(tab)

  if (readingExpanded) {
    // 展开态阅读期免裁至 60，仅在极端 DOM 上限（MAX_EXPANDED_MESSAGES = 1200）触发头部回收并入池
    const effectiveCount = tab.messages.filter(m => !isCroppedNoticeMessage(m)).length
    if (effectiveCount <= MAX_EXPANDED_MESSAGES) return
    const overflow = effectiveCount - MAX_EXPANDED_MESSAGES
    const scrollEl = msgRefs[tab.id]
    const oldScrollHeight = scrollEl ? scrollEl.scrollHeight : 0
    const oldScrollTop = scrollEl ? scrollEl.scrollTop : 0
    const dropped = []
    const kept = []
    for (const m of tab.messages) {
      if (isCroppedNoticeMessage(m)) continue
      if (dropped.length < overflow && !isProtectedRuntimeMessage(m, tab.currentAssistantId)) {
        dropped.push(m)
      } else {
        kept.push(m)
      }
    }
    if (!dropped.length) return
    elasticHistory.stashTrimmedHead(tab.id, dropped, { isCroppedNotice: isCroppedNoticeMessage })
    tab.hasMoreHistory = elasticHistory.hasMore(tab.id)
    tab._bufferTruncated = Boolean(elasticHistory.getState(tab.id)?.bufferTruncated)
    const notice = buildHistoryCroppedNotice(tab, {
      hasMore: tab.hasMoreHistory,
      truncated: tab._diskTruncated || tab._bufferTruncated,
    })
    tab.messages.splice(0, tab.messages.length, ...(notice ? [notice] : []), ...kept)
    if (scrollEl) {
      nextTick(() => {
        if (!scrollEl || activeChatId.value !== tab.id) return
        scrollEl.scrollTop = Math.max(0, oldScrollTop - (oldScrollHeight - scrollEl.scrollHeight))
        lastObservedScrollTopByChat.set(tab.id, scrollEl.scrollTop)
      })
    }
    return
  }

  const before = tab.messages.slice()
  const outcome = computeRuntimeHighWaterTrim(before, {
    maxMessages: MAX_MESSAGES,
    isBackground,
    isPinnedToBottom,
    currentAssistantId: tab.currentAssistantId ?? null,
    croppedNoticeField: history.croppedNoticeField,
    createCroppedNotice: () => buildHistoryCroppedNotice(tab, { hasMore: true }),
  })
  if (!outcome.trimmed) return
  if (chunkedHistoryMount.hasPendingMount(tab)) chunkedHistoryMount.discardMount(tab)

  const keptSet = new Set(outcome.nextMessages)
  const dropped = before.filter(m => !keptSet.has(m) && !isCroppedNoticeMessage(m))
  if (dropped.length) {
    elasticHistory.stashTrimmedHead(tab.id, dropped, { isCroppedNotice: isCroppedNoticeMessage })
    tab.hasMoreHistory = elasticHistory.hasMore(tab.id)
    tab._bufferTruncated = Boolean(elasticHistory.getState(tab.id)?.bufferTruncated)
  }

  const scrollEl = outcome.needsScrollCompensation ? msgRefs[tab.id] : null
  const oldScrollHeight = scrollEl ? scrollEl.scrollHeight : 0
  const oldScrollTop = scrollEl ? scrollEl.scrollTop : 0

  tab.messages.splice(0, tab.messages.length, ...outcome.nextMessages)
  syncHistoryTopNotice(tab)
  tab.pageSize = tab.pageSize || history.pageSize

  if (scrollEl) {
    nextTick(() => {
      if (!scrollEl || activeChatId.value !== tab.id) return
      const newScrollHeight = scrollEl.scrollHeight
      scrollEl.scrollTop = Math.max(0, oldScrollTop - (oldScrollHeight - newScrollHeight))
      lastObservedScrollTopByChat.set(tab.id, scrollEl.scrollTop)
    })
  }
}

function handlePanelFlushOnUnload() {
  flushAllStreams()
  flushOnUnload()
}

function trimMessages(tab, skipScrollCompensation) {
  if (!tab || !Array.isArray(tab.messages)) return
  if (isReadingExpandedHistory(tab)) {
    // 用户正在上方阅读历史：免裁至 60，仅受极端展开上限保护
    if (tab.messages.filter(m => !isCroppedNoticeMessage(m)).length > MAX_EXPANDED_MESSAGES) {
      trimMessagesIfHighWater(tab)
    }
    return
  }
  const effectiveCount = tab.messages.filter(m => !isCroppedNoticeMessage(m)).length
  if (effectiveCount <= MAX_MESSAGES) return
  if (chunkedHistoryMount.hasPendingMount(tab)) chunkedHistoryMount.discardMount(tab)

  const scrollEl = !skipScrollCompensation ? msgRefs[tab.id] : null
  const oldScrollHeight = scrollEl ? scrollEl.scrollHeight : 0
  const oldScrollTop = scrollEl ? scrollEl.scrollTop : 0

  const before = tab.messages.slice()
  const effective = before.filter(m => !isCroppedNoticeMessage(m))
  const cutIdx = elasticHistory.resolveCutIndex(effective)
  if (cutIdx <= 0) return
  const dropped = effective.slice(0, cutIdx)
  const keptTail = effective.slice(cutIdx)
  if (dropped.length) {
    elasticHistory.stashTrimmedHead(tab.id, dropped, { isCroppedNotice: isCroppedNoticeMessage })
    tab.hasMoreHistory = elasticHistory.hasMore(tab.id)
    tab._bufferTruncated = Boolean(elasticHistory.getState(tab.id)?.bufferTruncated)
  }
  const notice = buildHistoryCroppedNotice(tab, {
    hasMore: tab.hasMoreHistory,
    truncated: tab._diskTruncated || tab._bufferTruncated,
  })
  tab.messages.splice(0, tab.messages.length, ...(notice ? [notice] : []), ...keptTail)
  tab.pageSize = tab.pageSize || history.pageSize

  if (scrollEl) {
    nextTick(() => {
      if (!scrollEl) return
      const newScrollHeight = scrollEl.scrollHeight
      scrollEl.scrollTop = Math.max(0, oldScrollTop - (oldScrollHeight - newScrollHeight))
      lastObservedScrollTopByChat.set(tab.id, scrollEl.scrollTop)
    })
  }
}

// 会话编排（P3）：主进程程序化发送前请求物化目标 chat。目标会话若从未在本窗口
// 打开过（只在磁盘/扫描记录中存在），渲染端没有 chat 对象，流式消息会被丢弃。
// chatKey 形态说明：编排 chatKey 已是最终形态，与 chat.sessionId 同值。
// 不能走 buildChatFromSessionSummary 的二次前缀派生，物化后需显式对齐 sessionId。
async function onOrchestrateEnsureSession(data) {
  const chatKey = String(data?.chatKey || '')
  if (!chatKey) return
  const cwd = String(data?.cwd || '').trim()
  // 与 findProjectByCwd 同一归一（斜杠方向 / 尾斜杠 / 大小写）：裸 toLowerCase 比对在
  // 编排传来的 cwd 与侧栏里的写法不一致时找不到项目，物化失败、后续流消息全被丢弃
  const { project, created } = ensureCliAgentProjectForOrchestration({
    cwd,
    findExisting: findProjectByCwd,
    createAndActivate: createOrchestratedProject,
  })
  if (!project) return
  const existing = (project.chats || []).find(c => c.sessionId === chatKey || (data.cliSessionId && c.cliSessionId === data.cliSessionId))
  const ensuredModel = String(data.model || '').trim()
  const ensuredEffort = String(data.effort || '').trim()
  const ensuredModelTier = String(data.modelTier || '').trim()
  if (existing) {
    let touched = false
    if (!existing.cliSessionId && data.cliSessionId) {
      existing.cliSessionId = String(data.cliSessionId)
      touched = true
    }
    if (!existing.filePath && data.filePath) {
      existing.filePath = String(data.filePath)
      touched = true
    }
    if (data.titleSource === 'user' && data.title) {
      const lockedTitle = String(data.title)
      if (existing.name !== lockedTitle || !existing._userRenamed || existing.titleSource !== 'user') {
        existing.name = lockedTitle
        existing._userRenamed = true
        existing.titleSource = 'user'
        touched = true
      }
    }
    // 1.5.0 编排指定模型与思考强度：仅同步 UI 选择态，绝不触碰 tab.metrics（token/duration/cost）。
    if (ensuredModel && (existing.model !== ensuredModel || !existing._modelExplicit)) {
      existing.model = ensuredModel
      existing._modelExplicit = true
      touched = true
    }
    if (ensuredEffort && (existing.effort !== ensuredEffort || !existing._effortExplicit)) {
      existing.effort = ensuredEffort
      existing._effortExplicit = true
      touched = true
    }
    if (ensuredModelTier && existing.modelTier !== ensuredModelTier) {
      existing.modelTier = ensuredModelTier
      touched = true
    }
    if (data.parentChatKey) autoAssignOrchestratedSessionParent(project, existing, data)
    // 唤醒已有会话是明确的活跃边界：刷新时间戳并置顶。此前不刷新，被唤醒的会话仍停在
    // 原位置，指令发出后反而排在无关会话后面。typeof 守卫：本函数会被单测单独抠出执行，
    // 不带这两个壳内辅助函数（见 orchestrator-model-control 的注入清单）。
    if (typeof touchChatUpdatedAt === 'function') touchChatUpdatedAt(existing)
    if (typeof sortChatsByRecency === 'function') sortChatsByRecency(project.chats)
    touched = true
    if (touched) saveHistory({ immediate: true })
    // 从没在本窗口打开过的历史会话：趁指令气泡 / 流消息还没到，先把磁盘历史读进来
    // （加载期间这个会话的消息流先被扣住，结果回来后按原顺序回放；加载失败或没赶上的，
    // 本轮结束时由 AGENT_DONE 补做——上线前审查 P3-9）
    void ensureSessionMessagesLoaded(existing)
    void reconcileActiveRuns()
    scheduleOrchActivityProbe()
    return
  }
  const titleLocked = data.titleSource === 'user' || Boolean(data.title && !data.cliSessionId && !data.filePath)
  const chat = buildChatFromSessionSummary({
    chatKey,
    cliSessionId: data.cliSessionId || '',
    filePath: data.filePath || '',
    title: data.title || '',
    ...(titleLocked ? { titleSource: 'user' } : {}),
    cwd,
    // 物化即活跃：传入当前时刻（此前传 null，按时间投影排序时被当成 0 沉到列表底部）
    updatedAt: Date.now(),
  })
  // 编排 chatKey 已是最终形态：覆盖 sessionId 防二次前缀派生；id 保持
  // chat-<chatKey> 全局唯一，后续 AGENT_MESSAGE/AGENT_DONE 按 sessionId 精确命中
  chat.sessionId = chatKey
  if (data.cliSessionId && !chat.cliSessionId) chat.cliSessionId = String(data.cliSessionId)
  if (ensuredModel) {
    chat.model = ensuredModel
    chat._modelExplicit = true
  }
  if (ensuredEffort) {
    chat.effort = ensuredEffort
    chat._effortExplicit = true
  }
  if (ensuredModelTier) {
    chat.modelTier = ensuredModelTier
  }
  project.chats.unshift(chat)
  // 索引顺序与时间排序保持一致（新会话带最新时间戳，置顶）；守卫原因同上
  if (typeof sortChatsByRecency === 'function') sortChatsByRecency(project.chats)
  if (data.parentChatKey) autoAssignOrchestratedSessionParent(project, chat, data)
  if (created && activeProjectId.value === project.id) switchChat(chat.id)
  saveHistory({ immediate: true, force: true })
  debugLog('sessionRefresh', 'orchestrate ensure-session materialized', { chatKey, project: project.id })
  void reconcileActiveRuns()
  scheduleOrchActivityProbe()
}

// 运行态对账（对齐 claude/codex reconcile*ActiveRuns）：主进程存活 run → 点亮
// 对应 tab。onMounted 启动恢复与编排 ensure 物化共用（in-flight 锁防抖）。
let _activeRunsReconciling = false
async function reconcileActiveRuns() {
  if (_activeRunsReconciling) return
  _activeRunsReconciling = true
  try {
    const activeRuns = await invoke('getActiveRuns') || []
    const restored = runtime.restoreActiveRuns(projects.value.flatMap(project => project.chats || []), activeRuns)
    if (restored > 0) debugLog('sessionRefresh', 'active-runs reconciled', { restored })
  } catch (e) {
    debugLog('sessionRefresh', 'active-runs reconcile failed', { error: e?.message || String(e) })
  } finally {
    _activeRunsReconciling = false
  }
}

// ── 历史懒加载期间扣住目标会话的消息流（上线前审查 P3-9，规则见 codebuddyHistoryHydration）──
// 懒加载进行中时，这个会话的 AGENT_MESSAGE / AGENT_DONE 先按到达顺序扣住，加载完成后回放：
// 结果回来之前会话里只要先落了一条流消息且在运行，磁盘历史就水合不进来（内存优先）——
// 编排派发时指令气泡恰恰比 GET_SESSION 的结果先到
const heldStream = history.createHeldStream({
  resolveChat: payload => findChatBySessionKey(payload?.sessionId),
  applyMessage: onAgentMessage,
  applyDone: onOrderedAgentDone,
})

function hasPotentialAuthFailureHint(tab) {
  const list = tab?.messages
  if (!Array.isArray(list) || !list.length) return false
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const m = list[i]
    if (m?.role === 'system' && (m._authFailure === true || m._action === 'settings')) return true
  }
  return false
}

function extractNormalStreamAssistantText(msg, tab) {
  if (!msg || typeof msg !== 'object') return ''
  let raw = ''
  if (msg.type === 'assistant') {
    const blocks = Array.isArray(msg.message?.content)
      ? msg.message.content
      : (Array.isArray(msg.content) ? msg.content : null)
    raw = blocks
      ? blocks.filter(b => b && b.type === 'text' && typeof b.text === 'string').map(b => b.text).join('')
      : (typeof msg.text === 'string' ? msg.text : '')
  } else if ((msg.type === 'item.updated' || msg.type === 'item.completed') && msg.item?.type === 'agent_message') {
    raw = String(msg.item.message || msg.item.text || '').replace(/<thinking>[\s\S]*?<\/thinking>/g, '')
  } else {
    return ''
  }
  const list = Array.isArray(tab?.messages) ? tab.messages : []
  let lastAssistant = null
  for (let i = list.length - 1; i >= 0; i -= 1) {
    if (list[i]?.role === 'user') break
    if (list[i]?.role === 'assistant') { lastAssistant = list[i]; break }
  }
  const fullText = String(lastAssistant?.text || raw || '').trim()
  if (!fullText) return ''
  if (isErrorShapedMessage({ role: 'assistant', text: fullText }) || isAuthFailureText(fullText)) return ''
  return fullText
}

function healTabAuthFailureOnStreamMessage(payload) {
  const tab = payload?.sessionId ? findChatBySessionKey(payload.sessionId) : null
  if (!hasPotentialAuthFailureHint(tab)) return false
  const msg = payload?.msg
  if (!msg || typeof msg !== 'object') return false
  if (extractNormalStreamAssistantText(msg, tab)) {
    return clearTabAuthFailureHints(tab, { save: true })
  }
  const isCleanTurnComplete = (
    msg.type === 'turn.completed'
    || msg.type === 'task_complete'
    || (msg.type === 'result' && !msg.is_error && (!msg.subtype || msg.subtype === 'success'))
  )
  if (isCleanTurnComplete) {
    const authHintText = t('agent.authFailureHint')
    const withoutHints = tab.messages.filter(m => !isAuthFailureSystemHint(m, authHintText))
    if (!findTurnAuthFailure(withoutHints)) {
      return clearTabAuthFailureHints(tab, { save: true })
    }
  }
  return false
}

function onAgentMessageOrdered(payload) {
  if (heldStream.message(payload)) return
  onAgentMessage(payload)
  healTabAuthFailureOnStreamMessage(payload)
}

/**
 * 本轮的报错是鉴权失败（401 / 403）时，在对话里补一句人话和「去配置」入口；原始报错原样保留。
 * 一轮只补一次：补过的那一轮里已有带标记的系统消息；推入前先去重历史残留条目避免跨轮堆叠。
 */
function noteTurnAuthFailure(tab) {
  if (!findTurnAuthFailure(tab?.messages)) return false
  const authHintText = t('agent.authFailureHint')
  if (Array.isArray(tab?.messages)) {
    for (let i = tab.messages.length - 1; i >= 0; i -= 1) {
      const item = tab.messages[i]
      if (item?.role === 'system' && (item._authFailure === true || (item._action === 'settings' && item.text === authHintText))) {
        tab.messages.splice(i, 1)
      }
    }
  }
  pushTabMessage(tab, {
    id: nextMsgId(),
    role: 'system',
    text: authHintText,
    _action: 'settings',
    _authFailure: true,
  })
  smartScrollToBottom(tab.id)
  saveHistory()
  return true
}

/**
 * 被用户停止的那一轮在对话里留一条“已中断”系统标记：已经收到的半截回复留在上面，看得出这一轮没有正常结束。
 * 系统消息和其它消息一样存盘、恢复，不带新字段，不涉及历史格式。同一个回合只记一次。
 */
function noteTurnAborted(payload) {
  const tab = payload?.sessionId ? findChatBySessionKey(payload.sessionId) : null
  if (!tab) return false
  const text = t('agent.aborted')
  const last = tab.messages[tab.messages.length - 1]
  if (last?.role === 'system' && last.text === text) return false
  pushTabMessage(tab, { id: nextMsgId(), role: 'system', text })
  smartScrollToBottom(tab.id)
  saveHistory()
  return true
}

const _recentDoneSoundAt = new Map()
function recordDoneSoundPlayed(chatKey) {
  if (!chatKey) return
  const now = Date.now()
  _recentDoneSoundAt.set(chatKey, now)
  while (_recentDoneSoundAt.size > 32) {
    _recentDoneSoundAt.delete(_recentDoneSoundAt.keys().next().value)
  }
}

function onOrderedAgentDone(payload) {
  if (heldStream.done(payload)) return
  onAgentDone(payload)
  const doneSize = Number(payload?.fileSize ?? payload?.size) || 0
  if (doneSize > 0 && payload?.sessionId) {
    const doneTab = findChatBySessionKey(payload.sessionId)
    if (doneTab) doneTab.fileSize = doneSize
  }
  scheduleOrchActivityProbe()
  // 用户主动停止的那一轮不看；其余情况检查本轮的报错是不是鉴权失败（本轮无鉴权失败时自动清除历史残留提示）。
  if (payload?.reason !== 'aborted') {
    const failedChat = payload?.sessionId ? findChatBySessionKey(payload.sessionId) : null
    if (failedChat && !noteTurnAuthFailure(failedChat) && hasPotentialAuthFailureHint(failedChat)) {
      const authHintText = t('agent.authFailureHint')
      const withoutHints = failedChat.messages.filter(m => !isAuthFailureSystemHint(m, authHintText))
      if (!findTurnAuthFailure(withoutHints)) {
        clearTabAuthFailureHints(failedChat, { save: true })
      }
    }
  }
  // 四家统一回合结束通知（覆盖 completed 与 failed/interrupted，主动停止 aborted 免打扰）
  const doneReason = payload?.reason || 'completed'
  if (doneReason !== 'aborted') {
    const targetChatKey = payload?.sessionId || ''
    const { ownerProject, ownerTab, isBackgroundSession } = resolveSessionOwnership(targetChatKey)
    const isErrorEnd = doneReason === 'failed' || doneReason === 'interrupted'
    if (!isErrorEnd) {
      const lastSoundAt = targetChatKey ? (_recentDoneSoundAt.get(targetChatKey) || 0) : 0
      if (Date.now() - lastSoundAt > 1500) {
        recordDoneSoundPlayed(targetChatKey)
        void playDoneSound({ isBackgroundSession })
      }
    }
    sendAgentDesktopNotification({
      kind: isErrorEnd ? 'error' : 'done',
      agentTitle: profile.title,
      cwd: ownerProject?.cwd || ownerTab?.cwd || '',
      projectName: ownerProject?.name || '',
      sessionTitle: ownerTab?.title || ownerTab?.name || '',
      statusLabel: t(isErrorEnd ? 'settings.desktopNotifyStatusError' : 'settings.desktopNotifyStatusDone'),
      summaryText: extractLatestTurnSummary(ownerTab?.messages || [], isErrorEnd ? 'error' : 'done'),
      bodyText: t('settings.desktopNotifyTaskDone'),
      agentKey: profile.agentKey,
      projectId: ownerProject?.id || '',
      chatId: ownerTab?.id || '',
      chatKey: targetChatKey,
      runId: payload?.runId || '',
      isBackgroundSession,
      onJump: () => jumpToLocalOwnedSession(ownerProject, ownerTab),
    })
  }
  // 以“被停止”收尾的那一轮：留一条“已中断”标记（其它收尾原因不留）。
  if (payload?.reason === 'aborted') noteTurnAborted(payload)
  // 历史还没接上的会话（上次加载失败，或懒加载结果回来前会话已经在运行）：现在空闲了，补做
  const settledChat = payload?.sessionId ? findChatBySessionKey(payload.sessionId) : null
  if (settledChat && !settledChat._messagesLoaded) void ensureSessionMessagesLoaded(settledChat)
  // 若有排队消息，当前 turn 结束后自动 flush
  void flushQueuedInput(payload)
}

// 输入法组字期间到期的排队消息发送：先记下会话，等 compositionend 再发（见 flushQueuedInput）
const compositionFlushWaiting = new Set()

/**
 * 本轮结束后发送这个会话里排队的消息（targetTab lets queued flush run without stealing the
 * user's active tab）。
 *
 * 输入法正在组字时先不取走：sendMessage 在组字期间不发送（回车是「上屏」不是「发送」），取走之后
 * 再被挡回，这条排队消息就没了。等 compositionend 再按会话重新找一遍排队内容来发——这期间被
 * 停止（排队已清空）或会话被删除（找不到）的自然就不发了。
 */
async function flushQueuedInput(payload) {
  const target = resolveQueuedInputFlushTarget({
    payload,
    projects: projects.value,
    activeProject: activeProject.value,
  })
  if (!canFlushQueuedInputTarget(target)) return
  if (isComposing.value) {
    compositionFlushWaiting.add(target.tab)
    return
  }
  const { tab, text } = target
  tab._queuedInput = ''
  const queuedInputMessageId = tab._queuedInputMessageId || null
  await nextTick()
  await nextTick()
  await sendMessage(text, tab)
  if (tab._queuedInputMessageId === queuedInputMessageId) tab._queuedInputMessageId = null
}

function flushCompositionWaitingQueuedInput() {
  if (!compositionFlushWaiting.size) return
  const waiting = [...compositionFlushWaiting]
  compositionFlushWaiting.clear()
  for (const tab of waiting) void flushQueuedInput({ sessionId: tab.sessionId })
}

onMounted(async () => {
  await loadModelDefaults()
  void loadAccountLoginState()
  void runFirstUseCheck()
  void loadDeferredModelDefaults()
  window.addEventListener('beforeunload', persistActiveInputDraft)
  window.addEventListener('beforeunload', handlePanelFlushOnUnload)
  window.addEventListener('mindcraft-provider-activated', onMindCraftProviderActivated)
  listen('onAgentMessage', onAgentMessageOrdered)
  // 会话编排（P3）：程序化派发预激活物化（与 claude/codex 同链路）
  listen('onOrchestrateEnsureSession', onOrchestrateEnsureSession)
  listen('onAgentDone', onOrderedAgentDone)
  listen('onAgentMetrics', onMetricsUpdate)
  listen('onPermissionRequest', onAgentPermission)
  _unregAgentEvent = window.electronAPI.onAgentEvent((event) => {
    if (event?.agent && event.agent !== profile.agentKey) return
    const { shouldPlay } = shouldPlayNotificationSound(event)
    if (!shouldPlay) return
    const targetChatKey = event?.chatKey || ''
    const { isBackgroundSession } = resolveSessionOwnership(targetChatKey)
    recordDoneSoundPlayed(targetChatKey)
    void playDoneSound({ isBackgroundSession })
  })

  const restored = await loadHistory()
  if (!restored) {
    newProject()
  } else {
    activeProjectId.value = projects.value[projects.value.length - 1]?.id || null
    const p = activeProject.value
    if (p) p.hasDoneNotification = false
    if (p?.chats?.length) p.chats = sortChatsByRecency(p.chats)
    const latestChatId = getLatestChatId(p?.chats || [])
    if (latestChatId) switchChat(latestChatId)
    else activeChatId.value = null
  }
  const pendingEnsures = typeof drainPendingOrchestrateEnsures === 'function'
    ? drainPendingOrchestrateEnsures(profile.agentKey)
    : []
  if (Array.isArray(pendingEnsures) && pendingEnsures.length > 0) {
    for (const payload of pendingEnsures) {
      await onOrchestrateEnsureSession(payload)
    }
  }
  // 运行态对账先于后台扫描，避免慢 rollout I/O 阻塞 active-runs 和首屏。
  await reconcileActiveRuns()
  isReady.value = true
  initializing.value = false
  if (typeof refreshSessionControls === 'function') refreshSessionControls()
  quotaRequestSeq += 1
  quotaSnapshot.value = null
  quotaLoading.value = false
  if (quotaPopoverVisible.value) void refreshQuota({ force: true })
  if (typeof refreshThinkingState === 'function') void refreshThinkingState()
  if (typeof refreshActiveSessionInstructionState === 'function') void refreshActiveSessionInstructionState()
  if (restored) startInitialProjectScans()
  void nextTick(consumeExternalSessionJump)
})

// --- expose for codeHub unified tabs ---
defineExpose({
  projectTabData: projectTabSummaries,
  activeProjectId,
  createProject() { newProject(); return activeProjectId.value },
  switchProject,
  /** 按目录免弹窗直开项目，返回项目 id（cwd 为空返回 null）——CodeHub 速开启动器用 */
  openProjectByCwd,
  deleteProject(id) { const p = projects.value.find(x => x.id === id); if (p) requestDeleteProject(p) },
  refreshSessions,
  cancelScheduledRefresh,
  ready: isReady,
  jumpToMessage,
})

onDeactivated(() => {
  if (activeChatId.value) saveChatScroll(activeChatId.value)
})

onActivated(() => {
  nextTick(() => {
    if (activeChatId.value) restoreChatScroll(activeChatId.value)
    void consumeExternalSessionJump()
  })
})

onUnmounted(() => {
  cancelScheduledRefresh()
  stopMetricsTimer()
  window.removeEventListener('beforeunload', persistActiveInputDraft)
  window.removeEventListener('beforeunload', handlePanelFlushOnUnload)
  window.removeEventListener('mindcraft-provider-activated', onMindCraftProviderActivated)
  window.removeEventListener('mindcraft-jump-to-session', onExternalSessionJump)
  void persistActiveInputDraftAsync()
  handlePanelFlushOnUnload()
  disposeAgentStream()
  sessionDraft.dispose()
  dispose()
  elasticHistory.clearAll()
  lastObservedScrollTopByChat.clear()
  _unregAgentEvent?.()
  resolveProfileIpc(profile.ipc, 'offAgentListeners')?.()
  if (scrollThrottleTimer) { clearTimeout(scrollThrottleTimer); scrollThrottleTimer = null }
  if (wheelThrottleTimer) { clearTimeout(wheelThrottleTimer); wheelThrottleTimer = null }
  if (streamScrollTimer) { clearTimeout(streamScrollTimer); streamScrollTimer = null }
  if (streamScrollRaf) { cancelAnimationFrame(streamScrollRaf); streamScrollRaf = null }
})
</script>

<style>
.cc-wrap {
  --scrollbar-size: 6px;
  --scrollbar-radius: 4px;
  --scrollbar-track: transparent;
  --scrollbar-thumb: var(--cc-scrollbar-thumb);
  --scrollbar-thumb-hover: var(--cc-scrollbar-thumb-hover);
  scrollbar-width: thin;
  scrollbar-color: var(--scrollbar-thumb) var(--scrollbar-track);
}
.cc-wrap * { scrollbar-width: thin; scrollbar-color: var(--scrollbar-thumb) var(--scrollbar-track); }
.cc-wrap ::-webkit-scrollbar { width: var(--scrollbar-size); height: var(--scrollbar-size); background-color: transparent; }
.cc-wrap ::-webkit-scrollbar-track { background: var(--scrollbar-track); }
.cc-wrap ::-webkit-scrollbar-thumb { background: var(--scrollbar-thumb); border-radius: var(--scrollbar-radius); }
.cc-wrap ::-webkit-scrollbar-thumb:hover { background: var(--scrollbar-thumb-hover); }

.cc-wrap {
  --cc-content-max-width: 900px;
  display: flex; flex-direction: column; width: 100%; height: 100%;
  background: var(--cc-bg); color: var(--cc-text); overflow: hidden;
  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; font-size: 13px;
}
/* 单屏模式（单屏 / 最大化 / 窄屏 parked）：主内容消息区与输入区使用完整宽度，
   消除 900px 居中列在整窗单屏下产生的大块左右空白；分屏列仍保留上方默认值。 */
.cc-wrap.is-single-pane {
  --cc-content-max-width: 100%;
}
.cc-content { display: flex; flex: 1; overflow: hidden; min-height: 0; }
.cc-main { flex: 1; display: flex; flex-direction: column; overflow: hidden; min-width: 0; min-height: 0; container-type: inline-size; }
.cc-pending-locator {
  box-sizing: border-box;
  min-height: 32px;
  margin: 0 auto 4px;
  padding: 5px 12px;
  width: min(calc(100% - 24px), 900px);
  display: flex;
  align-items: center;
  gap: 7px;
  border: 1px solid color-mix(in srgb, var(--cc-primary) 30%, var(--cc-border));
  border-radius: 7px;
  background: color-mix(in srgb, var(--cc-primary) 6%, var(--cc-bg));
  color: var(--cc-text-secondary);
  font-size: 11px;
  line-height: 1.4;
}
.cc-pending-dot {
  width: 6px;
  height: 6px;
  flex: 0 0 6px;
  border-radius: 50%;
  background: var(--cc-primary);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--cc-primary) 12%, transparent);
}
.cc-pending-text { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cc-pending-jump {
  flex-shrink: 0;
  padding: 2px 7px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--cc-primary);
  font-size: 11px;
  cursor: pointer;
}
.cc-pending-jump:hover { background: color-mix(in srgb, var(--cc-primary) 10%, transparent); }

/* 专注分栏（内容优先）：左侧 Agent 列收窄时，手动展开的会话侧栏浮在
   聊天区上方，避免把窄列再挤成不可用；收起态仍是 28px 窄轨道。 */
.cc-wrap.is-focus-split .cc-content { position: relative; }
.cc-wrap.is-focus-split.is-split-drawer-open .cc-content { padding-left: 28px; }
.cc-wrap.is-focus-split .cc-content .cc-sidebar:not(.collapsed) {
  position: absolute;
  top: 0;
  bottom: 0;
  left: 0;
  z-index: 20;
  width: min(220px, 86%);
  box-shadow: 0 10px 28px var(--cc-shadow, rgba(0, 0, 0, 0.22));
}

.cc-init-overlay {
  position: absolute;
  inset: 0;
  z-index: 30;
  display: flex;
  align-items: center;
  justify-content: center;
  background: color-mix(in srgb, var(--cc-bg) 86%, transparent);
  backdrop-filter: blur(6px);
}

.cc-init-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  min-width: 280px;
  max-width: 360px;
  padding: 22px 24px;
  border: 1px solid var(--cc-border);
  border-radius: 16px;
  background: color-mix(in srgb, var(--cc-bg-secondary) 92%, transparent);
  box-shadow: 0 18px 40px rgba(0, 0, 0, 0.18);
}

.cc-init-spinner {
  width: 28px;
  height: 28px;
  border-radius: 50%;
  border: 3px solid color-mix(in srgb, var(--cc-border) 75%, transparent);
  border-top-color: var(--cc-primary);
  animation: cc-init-spin var(--mc-loading-spinner-duration) linear infinite;
}

.cc-init-title {
  font-size: 15px;
  font-weight: 600;
  color: var(--cc-text);
}

.cc-init-sub {
  font-size: 12px;
  line-height: 1.5;
  text-align: center;
  color: var(--cc-text-muted);
}

@keyframes cc-init-spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}

.cc-wrap.cc-first-query-lock :deep(.cc-toolbar) {
  pointer-events: none; opacity: 0.52; user-select: none; filter: saturate(0.7); overflow: hidden;
}

.cc-messages-area {
  flex: 1;
  min-height: 0;
  position: relative;
  overflow: hidden;
  contain: layout style;
}

.cc-messages-wrap {
  flex: 1;
  position: relative;
  overflow: hidden;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--cc-bg);
  contain: layout style;
}
.cc-messages { position: absolute; inset: 0; overflow-y: auto; overflow-x: hidden; padding: 12px 0 8px; transition: padding-top 0.2s ease; }
/* 宽窗口下消息与输入区同一居中列，避免内容无限拉宽（不改变滚动容器与 DOM 结构）。 */
.cc-messages.cc-messages-body {
  box-sizing: border-box;
  padding-left: max(10px, calc((100% - var(--cc-content-max-width)) / 2));
  padding-right: max(10px, calc((100% - var(--cc-content-max-width)) / 2));
}
.cc-messages-placeholder { display: flex; align-items: center; justify-content: center; pointer-events: none; user-select: none; }
.cc-messages-placeholder-inner { display: flex; flex-direction: column; align-items: center; gap: 8px; max-width: 280px; text-align: center; }
.cc-ph-icon { font-size: 28px; color: var(--cc-primary); opacity: 0.45; }
.cc-ph-title { font-size: 14px; font-weight: 600; color: var(--cc-ph-title); }
.cc-ph-sub { margin: 0; font-size: 12px; line-height: 1.5; color: var(--cc-ph-sub); }
.cc-browse-btn {
  display: flex; align-items: center; gap: 10px;
  margin-top: 16px; padding: 14px 32px;
  background: var(--cc-primary); color: var(--cc-btn-primary-text);
  border: none; border-radius: 10px;
  font-size: 16px; font-weight: 700;
  cursor: pointer; pointer-events: auto;
  transition: background 0.15s, transform 0.15s, box-shadow 0.15s;
  box-shadow: 0 2px 12px rgba(0,0,0,0.15);
}
.cc-browse-btn:hover {
  background: var(--cc-primary-hover);
  transform: translateY(-1px);
  box-shadow: 0 4px 18px rgba(0,0,0,0.22);
}
.cc-browse-btn svg { flex-shrink: 0; opacity: 0.9; }

.cc-input-area {
  padding: 8px 10px 10px; flex-shrink: 0; background: var(--cc-bg);
  border-top: 1px solid var(--cc-border-light); position: relative;
  width: 100%; box-sizing: border-box; max-height: none;
}
.cc-composer-inner {
  width: 100%;
  max-width: var(--cc-content-max-width);
  margin: 0 auto;
  position: relative;
}
.input-box {
  display: flex; flex-direction: column; gap: 4px; background: var(--cc-bg-secondary);
  border: 1px solid var(--cc-border); border-radius: 10px; padding: 6px 6px 6px 11px;
  min-height: 26px; margin-bottom: 4px; max-height: 280px; transition: border-color 0.15s;
}
.input-editor-row {
  display: flex; align-items: flex-end; gap: 5px; width: 100%; min-width: 0;
}
.input-box:focus-within {
  border-color: var(--cc-primary);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--cc-primary) 22%, transparent);
}
.cc-textarea:focus { box-shadow: none !important; }
.cc-textarea {
  flex: 1; background: none; border: none; outline: none; color: var(--cc-text);
  font-size: var(--mc-chat-font-size, 13px); line-height: 1.5; resize: none; min-height: 22px; max-height: 160px;
  overflow-y: auto;
  font-family: inherit; padding: 0;
}
.cc-textarea::placeholder { color: var(--cc-text-placeholder); }
.input-actions { display: flex; align-items: flex-end; gap: 3px; }
.send-btn {
  width: 28px; height: 28px; border-radius: 6px; background: var(--cc-primary); border: none;
  color: var(--cc-btn-primary-text); cursor: pointer; display: flex; align-items: center; justify-content: center;
  transition: background 0.12s;
}
.send-btn:disabled { background: var(--cc-btn-disabled-bg); color: var(--cc-btn-disabled-text); cursor: default; }
.send-btn:not(:disabled):hover { background: var(--cc-primary-hover); }
.abort-btn {
  width: 28px; height: 28px; border-radius: 6px; background: var(--cc-primary); border: none;
  color: var(--cc-btn-primary-text); cursor: pointer; display: flex; align-items: center; justify-content: center;
  transition: background 0.12s, transform 0.08s;
}
.abort-btn:hover { background: var(--cc-primary-hover); }
.abort-btn:active { transform: scale(0.96); }

/* CLI 工具栏：图片 + model / run mode / effort（按 profile 能力渲染）。
   与 Claude Code 输入区同一视觉语言：左侧图标按钮（28×24，圆角 5），右侧紧凑下拉（高 24，圆角 5，
   自绘箭头）。只用 --cc-* 主题 token，深浅主题共用一套规则；全部限定在 .cli-toolbar 下，
   这层样式不是 scoped，不能波及其它面板的同名类。 */
.cli-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 6px;
}
/* 左侧按钮间距 4px、右侧下拉间距 8px，与 Claude Code / Codex 输入工具栏相同 */
.cli-toolbar .toolbar-left,
.cli-toolbar .toolbar-right {
  display: flex;
  align-items: center;
  min-width: 0;
}
.cli-toolbar .toolbar-left { flex-shrink: 0; gap: 4px; }
/* 窄宽度：右侧下拉换行并右对齐，不挤压、不溢出 */
.cli-toolbar .toolbar-right {
  flex-shrink: 1;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
}
.cli-toolbar .toolbar-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  position: relative;
  width: 28px;
  height: 24px;
  border: 1px solid var(--cc-border-strong);
  background: var(--cc-bg-tertiary);
  color: var(--cc-text-muted);
  border-radius: 5px;
  cursor: pointer;
  padding: 0;
  transition: color 0.15s, background 0.15s, border-color 0.15s;
}
.cli-toolbar .toolbar-btn:hover:not(:disabled) {
  color: var(--cc-primary);
  background: var(--cc-border);
  border-color: var(--cc-primary);
}
.cli-toolbar .toolbar-btn:active:not(:disabled) { transform: translateY(1px); }
.cli-toolbar .toolbar-btn:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--cc-primary) 55%, transparent);
  outline-offset: 1px;
}
.cli-toolbar .toolbar-btn:disabled {
  opacity: 0.35;
  cursor: not-allowed;
}
.cli-toolbar .toolbar-btn svg { display: block; flex-shrink: 0; }
/* `@` / `/` 两个字符按钮与 Claude Code / Codex 输入工具栏同一字形 */
.cli-toolbar .toolbar-char {
  font-size: 14px;
  font-weight: 700;
  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', monospace;
  line-height: 1;
  display: block;
}
.cli-toolbar .mode-select {
  height: 24px;
  min-width: 96px;
  max-width: 240px;
  border-radius: 5px;
  border: 1px solid var(--cc-border-strong);
  background: var(--cc-bg-secondary);
  color: var(--cc-text-secondary);
  font-size: 11px;
  font-family: inherit;
  padding: 0 24px 0 8px;
  outline: none;
  cursor: pointer;
  appearance: none;
  -webkit-appearance: none;
  -moz-appearance: none;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  background-image: linear-gradient(45deg, transparent 50%, var(--cc-text-dim) 50%), linear-gradient(135deg, var(--cc-text-dim) 50%, transparent 50%);
  background-position: calc(100% - 11px) calc(50% - 1px), calc(100% - 7px) calc(50% - 1px);
  background-size: 4px 4px, 4px 4px;
  background-repeat: no-repeat;
  flex-shrink: 0;
}
.cli-toolbar .mode-select:hover:not(:disabled) {
  border-color: var(--cc-border-strong);
  color: var(--cc-text);
  background-color: var(--cc-bg-tertiary);
}
.cli-toolbar .mode-select:focus { border-color: var(--cc-border-focus); }
.cli-toolbar .mode-select:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--cc-primary) 55%, transparent);
  outline-offset: 1px;
}
.cli-toolbar .mode-select:active:not(:disabled) { transform: translateY(1px); }
.cli-toolbar .mode-select.open,
.cli-toolbar .mode-select[aria-expanded="true"] {
  border-color: var(--cc-primary);
  color: var(--cc-text);
  background-color: color-mix(in srgb, var(--cc-primary) 12%, var(--cc-bg-secondary));
}
.cli-toolbar .mode-select:disabled { opacity: 0.45; cursor: not-allowed; }
/* 模型 ID 可能很长：给足最小宽度，超长用省略号收住，不撑破工具栏 */
.cli-toolbar .cli-model-select { min-width: 180px; max-width: 260px; }
/* 占位态（未配置 / 登录后可选 / 加载中… / 加载失败 / 请选择）：文字弱化但保持可读 */
.cli-toolbar .mode-select.placeholder { color: var(--cc-text-dim); }
.cli-toolbar .mode-select.placeholder:disabled { opacity: 0.75; }
/* 模型按钮 / 运行模式按钮 / 会话选项按钮 / 额度按钮（非原生 select） */
.cli-toolbar .cli-model-btn,
.cli-toolbar .run-mode-btn,
.cli-toolbar .session-options-btn,
.cli-toolbar .quota-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 96px;
  max-width: 240px;
  padding: 0 8px;
  background-image: none;
  text-align: left;
  line-height: 1;
}
.cli-toolbar .cli-model-btn { min-width: 140px; max-width: 260px; }
.cli-toolbar .run-mode-btn { min-width: 108px; max-width: 200px; }
/* 会话选项是次级入口：比模型 / 执行模式更轻，避免三个并排的同权方盒。 */
.cli-toolbar .session-options-btn {
  min-width: 96px;
  max-width: 180px;
  border-color: var(--cc-border);
  background-color: transparent;
  color: var(--cc-text-muted);
}
.cli-toolbar .session-options-btn:hover:not(:disabled) {
  border-color: var(--cc-border-strong);
  background-color: var(--cc-bg-tertiary);
  color: var(--cc-text-secondary);
}
/* 额度按钮是紧凑次级胶囊：与会话选项同级，按内容收紧宽度 */
.cli-toolbar .quota-btn {
  min-width: 0;
  max-width: 120px;
  border-color: var(--cc-border);
  background-color: transparent;
  color: var(--cc-text-muted);
}
.cli-toolbar .quota-btn:hover:not(:disabled) {
  border-color: var(--cc-border-strong);
  background-color: var(--cc-bg-tertiary);
  color: var(--cc-text-secondary);
}
.cli-toolbar .quota-btn.open:not(:disabled) {
  border-color: var(--cc-primary);
  color: var(--cc-text);
  background-color: color-mix(in srgb, var(--cc-primary) 12%, var(--cc-bg-secondary));
}
.cli-toolbar .toolbar-pill-icon { width: 14px; height: 14px; flex-shrink: 0; opacity: 0.8; }
.cli-toolbar .toolbar-pill-caret { flex-shrink: 0; margin-left: auto; opacity: 0.65; transition: transform 0.12s; }
.cli-toolbar .mode-select.open .toolbar-pill-caret { transform: rotate(180deg); }
/* 胶囊文字：line-height 必须大于字体实际墨迹高度，否则 Chromium 下 .mode-select 的
   overflow:hidden + 原 line-height:1 会裁掉字母/中文的下半部分（10.5px/11px 字体实际
   墨迹约 11–12px，行盒只有 10.5–11px）。模型名与 · 档位分开：超长模型名只省略自己，
   保留 · 高 等档位后缀。 */
.cli-toolbar .toolbar-pill-label {
  display: flex;
  align-items: center;
  gap: 4px;
  flex: 1 1 auto;
  min-width: 0;
  line-height: 1.5;
  overflow: hidden;
  white-space: nowrap;
}
.cli-toolbar .toolbar-pill-model {
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  line-height: inherit;
}
.cli-toolbar .toolbar-pill-effort {
  flex: 0 0 auto;
  white-space: nowrap;
  line-height: inherit;
}
.cli-toolbar .run-mode-control,
.cli-toolbar .toolbar-session-wrap,
.cli-toolbar .toolbar-quota-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
}
.cli-toolbar .run-mode-menu-backdrop {
  position: fixed;
  inset: 0;
  z-index: 55;
  background: transparent;
}
.cli-toolbar .run-mode-menu {
  position: absolute;
  right: 0;
  bottom: calc(100% + 6px);
  z-index: 56;
  min-width: 140px;
  padding: 4px;
  background: var(--cc-bg-elevated);
  border: 1px solid var(--cc-border-strong);
  border-radius: 7px;
  box-shadow: 0 8px 24px var(--cc-shadow);
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.cli-toolbar .run-mode-menu-item {
  display: flex;
  align-items: center;
  gap: 6px;
  border: none;
  background: transparent;
  color: var(--cc-text-secondary);
  font-family: inherit;
  font-size: 12px;
  text-align: left;
  padding: 6px 8px;
  border-radius: 5px;
  cursor: pointer;
  white-space: nowrap;
}
.cli-toolbar .run-mode-menu-item:hover:not(.active) {
  background: var(--cc-menu-hover);
  color: var(--cc-text);
}
/* 选中项与悬停明显不同：主色底 + 主色文字 + 左侧 ✓。 */
.cli-toolbar .run-mode-menu-item.active {
  background: color-mix(in srgb, var(--cc-primary) 20%, var(--cc-bg-elevated));
  color: var(--cc-primary);
  font-weight: 600;
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--cc-primary) 35%, transparent);
}
.cli-toolbar .run-mode-menu-item:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--cc-primary) 55%, transparent);
  outline-offset: 1px;
}
.cli-toolbar .run-mode-menu-check {
  width: 12px;
  flex-shrink: 0;
  display: inline-flex;
  justify-content: center;
  color: var(--cc-primary);
  font-size: 11px;
  line-height: 1;
}
.cli-toolbar .run-mode-menu-label { flex: 1 1 auto; min-width: 0; }
/* 窄列（约 300–420px，专注分栏 30% 常见宽度）：工具栏紧凑/折行，不挤压
   左侧工具按钮，右侧模型/运行模式/会话选项按可用宽度自动换行；四家共用
   同一壳，样式一次生效。 */
@container (max-width: 460px) {
  .cc-input-area { padding: 6px 6px 8px; }
  .input-box { padding: 5px 5px 5px 9px; }
  .cli-toolbar {
    flex-wrap: wrap;
    align-items: flex-start;
    gap: 6px;
  }
  .cli-toolbar .toolbar-left { flex: 0 0 auto; }
  .cli-toolbar .toolbar-right {
    flex: 1 1 100%;
    min-width: 0;
    flex-wrap: wrap;
    justify-content: flex-start;
    gap: 4px;
  }
  .cli-toolbar .mode-select {
    height: 23px;
    min-width: 0;
    max-width: 100%;
    padding: 0 20px 0 6px;
    font-size: 10.5px;
  }
  .cli-toolbar .toolbar-right .cli-model-btn,
  .cli-toolbar .toolbar-right .run-mode-btn,
  .cli-toolbar .toolbar-right .session-options-btn,
  .cli-toolbar .toolbar-right .quota-btn {
    min-width: 0;
    max-width: 100%;
    padding: 0 6px;
    background-image: none;
  }
  .cli-toolbar .toolbar-pill-icon { width: 12px; height: 12px; }
  .cli-toolbar .toolbar-right > .cli-model-btn,
  .cli-toolbar .run-mode-control,
  .cli-toolbar .toolbar-session-wrap {
    flex: 1 1 92px;
    min-width: 0;
  }
  .cli-toolbar .toolbar-session-wrap .session-options-btn { width: 100%; }
  .cli-toolbar .run-mode-control .run-mode-btn { width: 100%; }
}
.cc-ph-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 8px;
  pointer-events: auto;
}
.cc-secondary-btn {
  border: 1px solid var(--cc-border-strong);
  background: transparent;
  color: var(--cc-text-secondary);
  border-radius: 8px;
  padding: 8px 14px;
  font-size: 12px;
  cursor: pointer;
}
.cc-secondary-btn:hover { color: var(--cc-text); background: var(--cc-menu-hover); }
/* 配置提示行（状态区）：未配置渠道时常驻；发送被配置 / 就绪检查拦截后也出现 */
.cc-wrap .cli-composer-status {
  display: flex; align-items: center; justify-content: space-between; gap: 8px;
  padding: 5px 2px 0; color: var(--cc-text-muted); font-size: 11px; line-height: 1.4;
}
.cc-wrap .cli-composer-settings {
  flex: 0 0 auto; border: none; background: transparent; color: var(--cc-primary);
  padding: 2px 4px; cursor: pointer; font-size: 11px; font-family: inherit;
}
.cc-wrap .cli-composer-settings:hover { color: var(--cc-text); background: var(--cc-menu-hover); border-radius: 4px; }

.drop-mask {
  position: fixed; inset: 0; background: var(--cc-drop-mask-bg);
  border: 2px dashed var(--cc-primary); z-index: 100;
  display: flex; align-items: center; justify-content: center;
  font-size: 15px; color: var(--cc-primary); pointer-events: none;
}

.top-dock-action {
  border: none; background: transparent; color: var(--cc-text-muted);
  font-size: 12px; cursor: pointer; padding: 2px 8px; border-radius: 6px;
}
.top-dock-action:hover { background: var(--cc-menu-hover); color: var(--cc-text); }

.cc-wrap .hljs { background: transparent !important; color: var(--cc-hljs-text) !important; }
.cc-wrap .hljs-keyword { color: var(--cc-hljs-keyword) !important; }
.cc-wrap .hljs-built_in { color: var(--cc-hljs-built-in) !important; }
.cc-wrap .hljs-string { color: var(--cc-hljs-string) !important; }
.cc-wrap .hljs-number { color: var(--cc-hljs-number) !important; }
.cc-wrap .hljs-comment { color: var(--cc-hljs-comment) !important; font-style: italic; }
.cc-wrap .hljs-function { color: var(--cc-hljs-function) !important; }
.cc-wrap .hljs-title { color: var(--cc-hljs-function) !important; }
.cc-wrap .hljs-params { color: var(--cc-hljs-params) !important; }
.cc-wrap .hljs-variable { color: var(--cc-hljs-params) !important; }
.cc-wrap .hljs-attr { color: var(--cc-hljs-params) !important; }
.cc-wrap .hljs-name { color: var(--cc-hljs-type) !important; }
.cc-wrap .hljs-tag { color: var(--cc-hljs-tag) !important; }
.cc-wrap .hljs-type { color: var(--cc-hljs-type) !important; }
.cc-wrap .hljs-literal { color: var(--cc-hljs-tag) !important; }
.cc-wrap .hljs-operator { color: var(--cc-hljs-operator) !important; }
.cc-wrap .hljs-punctuation { color: var(--cc-hljs-operator) !important; }
</style>
