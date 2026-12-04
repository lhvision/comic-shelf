import type { Component } from 'vue'
import BaseIcon from './BaseIcon.vue'
import IconClose from './IconClose.vue'
import IconCheck from './IconCheck.vue'
import IconHeart from './IconHeart.vue'
import IconHeartFilled from './IconHeartFilled.vue'
import IconSearch from './IconSearch.vue'
import IconInfo from './IconInfo.vue'
import IconMore from './IconMore.vue'
import IconArrowLeft from './IconArrowLeft.vue'
import IconArrowRight from './IconArrowRight.vue'
import IconArrowUp from './IconArrowUp.vue'
import IconArrowDown from './IconArrowDown.vue'
import IconChevronDown from './IconChevronDown.vue'
import IconChevronUp from './IconChevronUp.vue'
import IconMenu from './IconMenu.vue'
import IconUpload from './IconUpload.vue'
import IconDownload from './IconDownload.vue'
import IconCamera from './IconCamera.vue'
import IconExternalLink from './IconExternalLink.vue'
import IconRefresh from './IconRefresh.vue'
import IconPlus from './IconPlus.vue'
import IconMinus from './IconMinus.vue'
import IconLock from './IconLock.vue'
import IconUnlock from './IconUnlock.vue'
import IconBookOpen from './IconBookOpen.vue'
import IconEye from './IconEye.vue'
import IconEyeOff from './IconEyeOff.vue'
import IconArchive from './IconArchive.vue'
import IconGlobe from './IconGlobe.vue'
import IconTrash from './IconTrash.vue'
import IconUsers from './IconUsers.vue'
import IconCopy from './IconCopy.vue'
import IconLogOut from './IconLogOut.vue'
import IconPause from './IconPause.vue'
import IconPlay from './IconPlay.vue'
import IconMessageSquare from './IconMessageSquare.vue'
import IconFilm from './IconFilm.vue'
import IconTag from './IconTag.vue'
import IconPictureInPicture from './IconPictureInPicture.vue'
import IconUpscale from './IconUpscale.vue'
import type { IconName, IconSize } from './types'

export {
  BaseIcon,
  IconClose,
  IconCheck,
  IconHeart,
  IconHeartFilled,
  IconSearch,
  IconInfo,
  IconMore,
  IconArrowLeft,
  IconArrowRight,
  IconArrowUp,
  IconArrowDown,
  IconChevronDown,
  IconChevronUp,
  IconMenu,
  IconUpload,
  IconDownload,
  IconCamera,
  IconExternalLink,
  IconRefresh,
  IconPlus,
  IconMinus,
  IconLock,
  IconUnlock,
  IconBookOpen,
  IconEye,
  IconEyeOff,
  IconArchive,
  IconGlobe,
  IconTrash,
  IconUsers,
  IconCopy,
  IconLogOut,
  IconPause,
  IconPlay,
  IconMessageSquare,
  IconFilm,
  IconTag,
  IconPictureInPicture,
  IconUpscale,
}
export type { IconSize, IconName }

export const ICON_MAP: Record<IconName, Component> = {
  close: IconClose,
  check: IconCheck,
  heart: IconHeart,
  'heart-filled': IconHeartFilled,
  search: IconSearch,
  info: IconInfo,
  more: IconMore,
  'arrow-left': IconArrowLeft,
  'arrow-right': IconArrowRight,
  'arrow-up': IconArrowUp,
  'arrow-down': IconArrowDown,
  'chevron-down': IconChevronDown,
  'chevron-up': IconChevronUp,
  menu: IconMenu,
  upload: IconUpload,
  download: IconDownload,
  camera: IconCamera,
  'external-link': IconExternalLink,
  refresh: IconRefresh,
  plus: IconPlus,
  minus: IconMinus,
  lock: IconLock,
  unlock: IconUnlock,
  'book-open': IconBookOpen,
  eye: IconEye,
  'eye-off': IconEyeOff,
  archive: IconArchive,
  globe: IconGlobe,
  trash: IconTrash,
  users: IconUsers,
  copy: IconCopy,
  logout: IconLogOut,
  pause: IconPause,
  play: IconPlay,
  'message-square': IconMessageSquare,
  film: IconFilm,
  tag: IconTag,
  'picture-in-picture': IconPictureInPicture,
  upscale: IconUpscale,
}
