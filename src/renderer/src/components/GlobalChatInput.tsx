import { useEffect, useState, useRef } from 'react'
import { useStore } from '@renderer/store/useStore'
import { SessionTokenStats } from './shared/SessionTokenStats'
import { MODE_PLACEHOLDERS } from './chat-input/constants'
import { StylePicker } from './chat-input/StylePicker'
import { ComponentPicker } from './chat-input/ComponentPicker'
import { ChatChips } from './chat-input/ChatChips'
import { FileMentionMenu } from './chat-input/FileMentionMenu'
import { ChatInputActions } from './chat-input/ChatInputActions'
import { ModeToolbars } from './chat-input/ModeToolbars'
import { EmptyStarterCards } from './shared/EmptyStarterCards'
import { useChatActions, type SlashCommandEntry } from './chat-input/useChatActions'
import { useEnhancePrompt } from './chat-input/useEnhancePrompt'
import { PersistentStatusPill } from './chat-input/PersistentStatusPill'

export function GlobalChatInput({ emptyState = false }: { emptyState?: boolean }): React.ReactElement {
  const sendMessage = useStore((s) => s.sendMessage)
  const cancelStream = useStore((s) => s.cancelStream)
  // 精确按「当前会话 ID」判断是否流式运行：其他会话在后台运行时，本会话照常显示发送键并支持并发发起
  const isStreaming = useStore((s) => Boolean(s.currentConversationId && s.activeStreams[s.currentConversationId]))
  const currentMode = useStore((s) => s.currentMode)
  const streamingTokens = useStore((s) => (s.currentConversationId ? (s.activeStreams[s.currentConversationId]?.tokens ?? null) : null))
  const networkSearchOn = useStore((s) => s.networkSearchOn)
  const setNetworkSearchOn = useStore((s) => s.setNetworkSearchOn)
  const autoModeLevel = useStore((s) => s.autoModeLevel)
  const setAutoModeLevel = useStore((s) => s.setAutoModeLevel)
  const projectPath = useStore((s) => s.projectPath)
  const openProject = useStore((s) => s.openProject)
  const setProjectPath = useStore((s) => s.setProjectPath)
  const addAttachedFile = useStore((s) => s.addAttachedFile)
  const attachedFiles = useStore((s) => s.attachedFiles)
  const removeAttachedFile = useStore((s) => s.removeAttachedFile)
  const addPastedImage = useStore((s) => s.addPastedImage)
  const pastedImagePaths = useStore((s) => s.pastedImagePaths)
  const clearPastedImages = useStore((s) => s.clearPastedImages)
  const activeExperts = useStore((s) => s.activeExperts)
  const toggleExpert = useStore((s) => s.toggleExpert)
  const activeStyleId = useStore((s) => s.activeStyleId)
  const setActiveStyleId = useStore((s) => s.setActiveStyleId)
  const selectedComponentIds = useStore((s) => s.selectedComponentIds)
  const toggleComponent = useStore((s) => s.toggleComponent)
  const clearSelectedComponents = useStore((s) => s.clearSelectedComponents)
  const conversation = useStore((s) => s.conversations.find((c) => c.id === s.currentConversationId) ?? null)
  const refreshComputerUseStatus = useStore((s) => s.refreshComputerUseStatus)

  // 办公模式：初始化操控电脑状态
  useEffect(() => {
    if (currentMode === 'office') void refreshComputerUseStatus()
  }, [currentMode, refreshComputerUseStatus])

  const {
    text, setText, textareaRef, showSlashMenu, activeSlashCmd, setActiveSlashCmd,
    slashCommands, hasSkillCommands,
    showFileMention, matchedFiles, desktopMentionAvailable, selectedMentionIndex, setSelectedMentionIndex,
    insertFileMention, insertDesktopMention, handleMentionKeyDown,
    isDragOver, handleDragOver, handleDragLeave, handleDrop,
    handleSend, handleKeyDown, handleSlashCommand, handleAttachFile,
  } = useChatActions(currentMode, isStreaming, sendMessage, pastedImagePaths, addAttachedFile, addPastedImage, clearPastedImages, projectPath)

  const {
    isEnhancing, enhanceError, originalText,
    handleEnhancePrompt, handleUndoEnhance, clearOriginal,
  } = useEnhancePrompt({ text, setText, conversation, currentMode, projectPath, textareaRef })

  // ---- 语音输入文本回填 ----
  const textRef = useRef(text)
  textRef.current = text
  useEffect(() => {
    const handler = (e: Event): void => {
      const detail = (e as CustomEvent<string>).detail
      if (typeof detail !== 'string' || !detail) return
      const current = textRef.current
      const sep = current && !current.endsWith(' ') ? ' ' : ''
      const next = current + sep + detail
      textRef.current = next
      setText(next)
    }
    window.addEventListener('ximo:voice-text', handler)
    return () => window.removeEventListener('ximo:voice-text', handler)
  }, [setText])

  // ---- textarea 自动增高 ----
  useEffect(() => {
    const ta = textareaRef.current
    if (!ta) return
    ta.style.height = 'auto'
    ta.style.height = `${Math.min(ta.scrollHeight, 180)}px`
  }, [text])

  const placeholder = MODE_PLACEHOLDERS[currentMode]

  return (
    <div className={`relative z-10 px-5 ${emptyState ? 'pb-0 pt-4' : 'pb-3.5 pt-2.5'}`}>
      {/* 空态下输入框与引导卡片保持居中聚焦宽度，同时留足单行工具栏呼吸空间（避免设计模式/长模型名换行） */}
      <div className={`mx-auto ${emptyState ? 'max-w-[740px]' : 'max-w-4xl'}`}>
        <ChatChips
          attachedFiles={attachedFiles}
          onRemoveFile={removeAttachedFile}
          currentMode={currentMode}
          activeExperts={activeExperts}
          onToggleExpert={toggleExpert}
          activeStyleId={activeStyleId}
          onClearStyle={() => setActiveStyleId(null)}
          selectedComponentIds={selectedComponentIds}
          onToggleComponent={toggleComponent}
          onClearComponents={clearSelectedComponents}
          activeSlashCmd={activeSlashCmd}
          onClearSlashCmd={() => setActiveSlashCmd(null)}
        />

        <PersistentStatusPill />

        <div
          className={`composer-dock transition-[border-color,box-shadow] duration-fast ease-out-quart ${
            isStreaming
              ? 'beam-border border-accent/35'
              : isDragOver
                ? 'border-accent ring-2 ring-accent/20'
                : ''
          }`}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
        >
          <textarea
            ref={textareaRef}
            value={text}
            onChange={(e) => { setText(e.target.value); clearOriginal() }}
            onKeyDown={handleKeyDown}
            placeholder={placeholder}
            rows={emptyState ? 2 : 1}
            className="no-drag min-h-[52px] w-full resize-none bg-transparent px-4 pt-4 pb-2 text-[15px] leading-relaxed text-text-primary placeholder:text-text-muted focus:outline-none"
            style={{ maxHeight: '180px' }}
          />

          {enhanceError && (
            <div className="flex items-center gap-1.5 px-4 py-1 text-caption text-state-error">
              <span>⚠</span>
              <span>增强失败：{enhanceError}</span>
            </div>
          )}

          {showFileMention && (
            <FileMentionMenu
              files={matchedFiles}
              selectedIndex={selectedMentionIndex}
              desktopMention={desktopMentionAvailable}
              onSelect={insertFileMention}
              onSelectDesktop={insertDesktopMention}
              onHover={setSelectedMentionIndex}
            />
          )}

          <ChatInputActions
            onAttachFile={handleAttachFile}
            onAtSign={() => {
              const ta = textareaRef.current
              if (!ta) return
              const cursorPos = ta.selectionStart
              const newText = text.slice(0, cursorPos) + '@' + text.slice(cursorPos)
              setText(newText)
              requestAnimationFrame(() => { ta.focus(); ta.setSelectionRange(cursorPos + 1, cursorPos + 1) })
            }}
            networkSearchOn={networkSearchOn}
            onToggleNetwork={() => setNetworkSearchOn(!networkSearchOn)}
            autoModeLevel={autoModeLevel}
            onAutoModeChange={setAutoModeLevel}
            isStreaming={isStreaming}
            streamingTokens={streamingTokens}
            text={text}
            onSend={handleSend}
            onCancel={cancelStream}
            currentMode={currentMode}
            onEnhancePrompt={() => void handleEnhancePrompt()}
            isEnhancing={isEnhancing}
            onUndoEnhance={handleUndoEnhance}
            canUndo={originalText !== null}
          >
            {currentMode === 'design' ? (<><StylePicker /><ComponentPicker /></>) : null}
          </ChatInputActions>
        </div>

        {showSlashMenu && (
          <div className="popover-menu mt-2 p-1.5 animate-scale-in">
            {/* 内置命令 */}
            {slashCommands.filter((c) => !c.skillId).map(({ cmd, label, systemHint }) => (
              <button
                key={cmd}
                onClick={() => handleSlashCommand(cmd, systemHint)}
                className="flex w-full items-center gap-2 rounded-panel px-3 py-1.5 text-left text-xs text-text-secondary hover:bg-bg-hover hover:text-text-primary transition-colors active:scale-[0.97]"
              >
                <span className="font-mono text-accent">{cmd}</span>
                <span className="text-text-muted">{label}</span>
              </button>
            ))}
            {/* 导入技能命令分区 */}
            {hasSkillCommands && (
              <>
                <div className="mt-1.5 mb-0.5 border-t border-border-subtle pt-1.5 text-caption font-medium text-text-muted px-3">
                  导入技能
                </div>
                {slashCommands.filter((c): c is SlashCommandEntry & { skillId: string } => Boolean(c.skillId)).map(({ cmd, label, description, systemHint }) => (
                  <button
                    key={cmd}
                    onClick={() => handleSlashCommand(cmd, systemHint)}
                    className="flex w-full items-center gap-2 rounded-panel px-3 py-1.5 text-left text-xs text-text-secondary hover:bg-bg-hover hover:text-text-primary transition-colors active:scale-[0.97]"
                    title={description}
                  >
                    <span className="font-mono text-accent">{cmd}</span>
                    <span className="truncate text-text-muted">{description || label}</span>
                  </button>
                ))}
              </>
            )}
          </div>
        )}

        {/* 底部统一单行状态栏：左侧项目/快捷指令 + 右侧上下文与速率遥测 */}
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 px-1.5 pt-2.5 empty:hidden">
          <ModeToolbars
            currentMode={currentMode}
            projectPath={projectPath}
            onOpenProject={openProject}
            onClearProject={() => setProjectPath('')}
            onSlashCommand={handleSlashCommand}
            emptyState={emptyState}
          />
          <SessionTokenStats conversation={conversation} />
        </div>

        {emptyState && (
          <EmptyStarterCards
            currentMode={currentMode}
            projectPath={projectPath}
            onSlashCommand={handleSlashCommand}
            onFocusInput={() => textareaRef.current?.focus()}
          />
        )}
      </div>
    </div>
  )
}
