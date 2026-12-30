/**
 * Shared UI primitives — shadcn/ui components (new-york style, neutral gray palette).
 *
 * @module shared/ui
 */
export {
  AlertDialog,
  AlertDialogPortal,
  AlertDialogOverlay,
  AlertDialogTrigger,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogFooter,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogAction,
  AlertDialogCancel,
} from './alert-dialog';
export { Badge, badgeVariants, type BadgeProps, type BadgeTone } from './badge';
export { BarTabStrip } from './bar-tab-strip';
export type { BarTab, BarTabStripProps } from './bar-tab-strip';
export { Banner, bannerVariants } from './banner';
export type { BannerVariant, BannerProps } from './banner';
export { BoundedNumberInput } from './bounded-number-input';
export type { BoundedNumberInputProps } from './bounded-number-input';
export { Button, buttonVariants } from './button';
export type { ButtonSize, ButtonProps } from './button';
export {
  Card,
  cardVariants,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
  CardFooter,
} from './card';
export type { CardProps } from './card';
export { Checkbox, type CheckboxProps } from './checkbox';
export { DetailRow } from './detail-row';
export type { DetailRowProps } from './detail-row';
export { EmptyState, emptyStateIconVariants } from './empty-state';
export type { EmptyStateProps, EmptyStateAction } from './empty-state';
export { ExternalLinkAnchor } from './external-link-anchor';
export type { ExternalLinkAnchorProps } from './external-link-anchor';
export { QueryErrorState } from './query-error-state';
export type { QueryErrorStateProps } from './query-error-state';
export { RemovableChip, type RemovableChipProps } from './removable-chip';
export { Spinner, spinnerVariants } from './spinner';
export type { SpinnerProps } from './spinner';
export { Collapsible, CollapsibleTrigger, CollapsibleContent } from './collapsible';
export { InfoTip } from './info-tip';
export type { InfoTipProps } from './info-tip';
export { MoreDetails } from './more-details';
export type { MoreDetailsProps } from './more-details';
export { Progress } from './progress';
export type { ProgressProps } from './progress';
export { PromptSuggestionChips } from './PromptSuggestionChips';
export type { PromptSuggestionChipsProps, PromptSuggestionChipSize } from './PromptSuggestionChips';
export { Input } from './input';
export type { InputProps } from './input';
export {
  Command,
  CommandInput,
  CommandList,
  CommandEmpty,
  CommandGroup,
  CommandItem,
  CommandShortcut,
  CommandSeparator,
} from './command';
export { CopyButton } from './copy-button';
export type { CopyButtonProps } from './copy-button';
export {
  Dialog,
  DialogPortal,
  DialogOverlay,
  DialogClose,
  DialogTrigger,
  DialogContent,
  DialogHeader,
  DialogBody,
  DialogFooter,
  DialogTitle,
  DialogDescription,
} from './dialog';
export {
  Drawer,
  DrawerPortal,
  DrawerOverlay,
  DrawerClose,
  DrawerTrigger,
  DrawerContent,
  DrawerHeader,
  DrawerFooter,
  DrawerTitle,
  DrawerDescription,
} from './drawer';
export {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuCheckboxItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuGroup,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuSubContent,
} from './dropdown-menu';
export { Feed } from './feed';
export type { FeedProps } from './feed';
export {
  Field,
  fieldVariants,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSeparator,
  FieldSet,
  FieldTitle,
} from './field';
export { FieldCard, FieldCardContent, CollapsibleFieldCard } from './field-card';
export type { CollapsibleFieldCardProps } from './field-card';
export { FloatingPanel, clampGeometry } from './floating-panel';
export type { FloatingPanelProps, FloatingPanelGeometry } from './floating-panel';
export { PaneResizeHandle } from './pane-resize-handle';
export type { PaneResizeHandleProps } from './pane-resize-handle';
export { HoverCard, HoverCardTrigger, HoverCardContent } from './hover-card';
export {
  IdentityAvatar,
  identityAvatarVariants,
  identityMarkRing,
  IDENTITY_MARK_GROUP,
  IDENTITY_BADGE_WAKE,
} from './identity-avatar';
export type { IdentityAvatarProps } from './identity-avatar';
export { AGENT_GLYPH, ORIGIN_GLYPH, platformGlyph } from './identity-glyphs';
export type { IdentityGlyph } from './identity-glyphs';
export {
  STATUS_DOT_COLOR,
  STATUS_DOT_HALO,
  STATUS_DOT_LABEL,
  STATUS_DOT_PULSE,
  STATUS_TONE_BORDER_LEFT,
  STATUS_TONE_DOT,
  STATUS_TONE_SURFACE,
  STATUS_TONE_TEXT,
  statusDotClass,
} from './status-dot';
export type { IdentityStatus, StatusSignal, StatusTone } from './status-dot';
export { PRESS_CARD, PRESS_MARK, PRESS_ROW } from './press';
export { IdentityHoverCard } from './identity-hover-card';
export type {
  IdentityHoverCardProps,
  IdentityHoverCardDescriptor,
  IdentityHoverCardAgentInfo,
} from './identity-hover-card';
export { ApprovalRequest, ApprovalRequestBox } from './approval-request';
export { ApprovalRequestNotes, ApprovalRequestPath, ApprovalRequestText } from './approval-request';
export { HiddenCharacterText, type HiddenCharacterTextProps } from './hidden-character-text';
export { InlineCode } from './inline-code';
export { Kbd } from './kbd';
export { Label } from './label';
export { Notice } from '@dork-labs/ui/notice';
export type { NoticeProps, NoticeTone } from '@dork-labs/ui/notice';
export { PasswordInput, type PasswordInputProps } from './password-input';
export { ProvenanceChip, type ProvenanceChipProps } from './provenance-chip';
export { SettingRow, SwitchSettingRow } from './setting-row';
export type { SettingRowProps, SwitchSettingRowProps } from './setting-row';
export { TabbedDialog } from './tabbed-dialog';
export type { TabbedDialogProps, TabbedDialogTab } from './tabbed-dialog';
export { PathBreadcrumb } from './path-breadcrumb';
export type { PathBreadcrumbProps } from './path-breadcrumb';
export {
  Popover,
  PopoverTrigger,
  PopoverContent,
  PopoverAnchor,
  PopoverHeader,
  PopoverTitle,
  PopoverDescription,
} from './popover';
export { RadioGroup, RadioGroupItem } from './radio-group';
export type { RadioGroupItemProps } from './radio-group';
export { SegmentedControl, SegmentedControlItem } from './segmented-control';
export { PermissionStateSwitch, type PermissionStateSwitchProps } from './permission-state-switch';
export {
  NavigationLayout,
  NavigationLayoutBody,
  NavigationLayoutSidebar,
  NavigationLayoutSectionHeader,
  NavigationLayoutGroupToggle,
  NavigationLayoutTabList,
  NavigationLayoutItem,
  NavigationLayoutContent,
  NavigationLayoutPanel,
  NavigationLayoutPanelHeader,
  NavigationLayoutDialogHeader,
  useNavigationLayout,
} from './navigation-layout';
export type {
  NavigationLayoutBodyProps,
  NavigationLayoutContentProps,
  NavigationLayoutDialogHeaderProps,
  NavigationLayoutGroupToggleProps,
  NavigationLayoutTabListProps,
  NavigationLayoutItemProps,
  NavigationLayoutPanelHeaderProps,
  NavigationLayoutPanelProps,
  NavigationLayoutProps,
  NavigationLayoutSectionHeaderProps,
  NavigationLayoutSidebarProps,
} from './navigation-layout';
export {
  ContextMenu,
  ContextMenuTrigger,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuCheckboxItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuGroup,
  ContextMenuSub,
  ContextMenuSubTrigger,
  ContextMenuSubContent,
  ContextMenuRadioGroup,
  ContextMenuRadioItem,
} from './context-menu';
export {
  ResponsiveDialog,
  ResponsiveDialogTrigger,
  ResponsiveDialogContent,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
  ResponsiveDialogDescription,
  ResponsiveDialogFooter,
  ResponsiveDialogClose,
  ResponsiveDialogBody,
  ResponsiveDialogFullscreenToggle,
  useResponsiveDialog,
} from './responsive-dialog';
export type {
  ResponsiveDialogProps,
  ResponsiveDialogContentProps,
  ResponsiveDialogBodyProps,
} from './responsive-dialog';
export {
  ResponsivePopover,
  ResponsivePopoverTrigger,
  ResponsivePopoverContent,
  ResponsivePopoverTitle,
  useResponsivePopover,
} from './responsive-popover';
export type { ResponsivePopoverProps } from './responsive-popover';
export {
  ResponsiveSheet,
  ResponsiveSheetTrigger,
  ResponsiveSheetClose,
  ResponsiveSheetContent,
  ResponsiveSheetHeader,
  ResponsiveSheetFooter,
  ResponsiveSheetTitle,
  ResponsiveSheetDescription,
  responsiveSheetContentVariants,
} from './responsive-sheet';
export { ScanLine } from './ScanLine';
export type { ScanLineProps } from './ScanLine';
export { ScrollArea, ScrollBar } from './scroll-area';
export {
  ResponsiveDropdownMenu,
  ResponsiveDropdownMenuTrigger,
  ResponsiveDropdownMenuContent,
  ResponsiveDropdownMenuItem,
  ResponsiveDropdownMenuLabel,
  ResponsiveDropdownMenuRadioGroup,
  ResponsiveDropdownMenuRadioItem,
  ResponsiveDropdownMenuSeparator,
} from './responsive-dropdown-menu';
export type {
  ResponsiveDropdownMenuItemProps,
  ResponsiveDropdownMenuProps,
  ResponsiveDropdownMenuRadioGroupProps,
  ResponsiveDropdownMenuRadioItemProps,
} from './responsive-dropdown-menu';
export {
  useResponsiveContextMenu,
  ResponsiveContextMenu,
  ResponsiveContextMenuTrigger,
  ResponsiveContextMenuContent,
  ResponsiveContextMenuItem,
  ResponsiveContextMenuSeparator,
} from './responsive-context-menu';
export type {
  ResponsiveContextMenuItemProps,
  ResponsiveContextMenuProps,
  ResponsiveContextMenuTriggerProps,
} from './responsive-context-menu';
export {
  Select,
  SelectGroup,
  SelectValue,
  SelectTrigger,
  SelectContent,
  SelectItem,
} from './select';
export type { SelectTriggerProps, SelectItemProps } from './select';
export { Separator } from './separator';
export { Slider } from './slider';
export { PermissionModeScopeNote } from './permission-mode-scope-note';
export type { PermissionModeScopeNoteProps } from './permission-mode-scope-note';
export { Switch, switchVariants } from './switch';
export type { SwitchSize, SwitchProps } from './switch';
export { TrustDial, TrustModeIcon, stopLabel, CANONICAL_TRUST_STOPS } from './trust-dial';
export type { TrustDialProps } from './trust-dial';
export { TRUST_TONE_TEXT, trustTone, trustToneAccent, trustToneText } from './trust-tone';
export type { TrustTone } from './trust-tone';
export { consentActionLabel, consentAsksNote } from './consent-ritual-copy';
export { UnattendedAutonomyDialog } from './unattended-autonomy-dialog';
export type { UnattendedAutonomyDialogProps } from './unattended-autonomy-dialog';
export {
  Table,
  TableHeader,
  TableBody,
  TableFooter,
  TableHead,
  TableRow,
  TableCell,
  TableCaption,
} from './table';
export { DataTable } from './data-table';
export type { DataTableProps, DataTableGrouping } from './data-table';
export { Tabs, TabsList, TabsTrigger, TabsContent } from './tabs';
export { useRovingTabList } from './use-roving-tab-list';
export type {
  RovingTabProps,
  RovingTabListApi,
  TabActivationSource,
  UseRovingTabListParams,
} from './use-roving-tab-list';
export type { TabsListProps } from './tabs';
export { DevLinkTag, DevLinkPath } from './dev-link-tag';
export type { DevLinkTagProps, DevLinkPathProps } from './dev-link-tag';
export { DirectoryPicker } from './DirectoryPicker';
export type { DirectoryPickerProps } from './DirectoryPicker';
export { PageContainer, pageContainerVariants } from './page-container';
export type { PageContainerProps } from './page-container';
export {
  PageHeading,
  PAGE_HEADING_PENDING_WAIT_MS,
  focusPageHeading,
  pageHeadingHasFocus,
} from './page-heading';
export type { FocusPageHeadingOptions, PageHeadingProps } from './page-heading';
export { PathInput } from './path-input';
export type { PathInputProps } from './path-input';
export { Skeleton } from './skeleton';
export { ContributedIcon, isRenderableIcon } from './contributed-icon';
export type { ContributedIconProps } from './contributed-icon';
export { Textarea } from './textarea';
export { Toaster } from './sonner';
export * from './tooltip';
export * from './account-dot';
export {
  UsageBar,
  UsageMiniBars,
  usageMiniBarsLabel,
  type UsageBarProps,
  type UsageMiniBarsProps,
} from './usage-bar';
export { FeatureDisabledState } from './FeatureDisabledState';
export type { FeatureDisabledStateProps } from './FeatureDisabledState';
export { LinkifiedText, containsUrl } from './linkified-text';
export type { LinkifiedTextProps } from './linkified-text';
export { LinkSafetyModal } from './link-safety-modal';
export { MarkdownCodePre, MarkdownContent, type MarkdownContentProps } from './markdown-content';
export { MarkdownErrorBoundary } from './markdown-error-boundary';
export type { MarkdownErrorBoundaryProps } from './markdown-error-boundary';
export { MarkdownLink, type MarkdownLinkProps } from './markdown-link';
export * from './image-lightbox';
export { MentionPill, mentionPillVariants } from './mention-pill';
export type { MentionPillProps } from './mention-pill';
export {
  Sheet,
  SheetTrigger,
  SheetClose,
  SheetContent,
  SheetHeader,
  SheetFooter,
  SheetTitle,
  SheetDescription,
} from './sheet';
export {
  TextField,
  TextareaField,
  SelectField,
  SwitchField,
  CheckboxField,
  PasswordField,
  SubmitButton,
} from './form-fields';
export type {
  TextFieldProps,
  TextareaFieldProps,
  SelectFieldProps,
  SwitchFieldProps,
  CheckboxFieldProps,
  PasswordFieldProps,
  SubmitButtonProps,
} from './form-fields';
export {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupAction,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInput,
  SidebarInset,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuBadge,
  SidebarMenuButton,
  sidebarMenuButtonVariants,
  SidebarMenuItem,
  SidebarMenuSkeleton,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  SidebarProvider,
  SidebarRail,
  SidebarSeparator,
  SidebarTrigger,
  useSidebar,
  SidebarContext,
  SIDEBAR_MENU_ITEM_ATTRS,
} from './sidebar';
export type { SidebarContextProps, SidebarTriggerProps } from './sidebar';
export * from './browser-chrome';
export { FilterBar, type FilterBarProps } from './filter-bar';
export { RouteErrorFallback } from './route-error-fallback';
export { NotFoundFallback } from './not-found-fallback';
export { AppCrashFallback } from './app-crash-fallback';
export {
  TourSpotlight,
  type TourSpotlightProps,
  TourCaption,
  type TourCaptionProps,
  useAnchorResolver,
  usePrefersReducedMotion,
  ANCHOR_TIMEOUT_MS,
  ANCHOR_POLL_INTERVAL_MS,
  type AnchorStatus,
  type AnchorResolution,
} from './tour-spotlight';

// ── The sidebar's two shared primitives, and the menu-as-data they both render ──
export {
  SidebarMenuNodes,
  SidebarMenuSurface,
  useGuardedMenuNodes,
  SIDEBAR_MENU_GUTTER,
} from './sidebar-menu-node';
export type {
  SidebarMenuActionNode,
  SidebarMenuChoice,
  SidebarMenuNode,
  SidebarMenuNote,
  SidebarMenuRadioSubmenu,
  SidebarMenuSubmenu,
  SidebarMenuVariant,
} from './sidebar-menu-node';
export type { SidebarMenuNodesProps, SidebarMenuSurfaceProps } from './sidebar-menu-node';
export { SidebarRow, SIDEBAR_ROW_INSET, sidebarRowVariants } from './sidebar-row';
export * from './sidebar-glyph';
export { CountPill, COUNT_PILL_CAP, CORNER_COUNT_CAP, MENTION_COUNT_CAP } from './count-pill';
export { formatPillCount, type CountPillProps, type CountTone } from './count-pill';
export { Chip, chipVariants, type ChipProps } from './chip';
export {
  TOUCH_TARGET_MIN_H,
  TOUCH_TARGET_RESPONSIVE_H,
  TOUCH_TARGET_RESPONSIVE_SIZE,
} from './touch-target';
export type {
  RowDragBindings,
  SidebarRowMenu,
  SidebarRowMotion,
  SidebarRowProps,
} from './sidebar-row';
export { SectionHeader, SECTION_HEADER_INSET, SIDEBAR_HOVER_REVEAL } from './section-header';
export type { SectionHeaderProps } from './section-header';
export { BottomSlot, type BottomSlotCandidate, type BottomSlotProps } from './bottom-slot';
export { ListRow, type ListRowProps } from './list-row';
export { ROW_FOCUS_CLASS, rowState, rowStateVariants, rowTintVariants, type RowState } from './row';

// Three small rows the transcript and the Ask card both draw. They lived inside
// `features/chat/ui/primitives` until `features/ask` needed them too — and a
// feature reaching into another feature's internals is the cycle P1 already
// refused once, so they moved DOWN rather than sideways.
export { OptionRow, type OptionRowProps } from './option-row';
export { CompactResultRow, type CompactResultRowProps } from './compact-result-row';
export { UnverifiedCatalogNotice } from './unverified-catalog-notice';
export { TruncatedOutput, type TruncatedOutputProps } from './truncated-output';

export { RequestCode, ApprovalAnswerNote } from './request-code';
