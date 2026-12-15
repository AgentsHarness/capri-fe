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
import { usageRpc } from './usage'
import { guestTokensRpc } from './guestTokens'
import { usersRpc } from './users'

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
  ...usageRpc,
  ...guestTokensRpc,
  ...usersRpc,
}

export type RpcApi = {
  [K in keyof typeof rpcMixins]: OmitThisParameter<(typeof rpcMixins)[K]>
}
