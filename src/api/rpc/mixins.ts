import { sessionsRpc } from './sessions'
import { runtimesRpc } from './runtimes'
import { gitRpc } from './git'
import { toolsRpc } from './tools'
import { promptRpc } from './prompt'
import { hostsRpc } from './hosts'
import { tasksRpc } from './tasks'
import { queueRpc } from './queue'
import { searchRpc } from './search'
import { goalRpc } from './goal'
import { assistRpc } from './assist'
import { guestTokensRpc } from './guestTokens'
import { usersRpc } from './users'
import { notificationsRpc } from './notifications'

export const rpcMixins = {
  ...sessionsRpc,
  ...runtimesRpc,
  ...gitRpc,
  ...toolsRpc,
  ...promptRpc,
  ...hostsRpc,
  ...tasksRpc,
  ...queueRpc,
  ...searchRpc,
  ...goalRpc,
  ...assistRpc,
  ...guestTokensRpc,
  ...usersRpc,
  ...notificationsRpc,
}

export type RpcApi = {
  [K in keyof typeof rpcMixins]: OmitThisParameter<(typeof rpcMixins)[K]>
}
