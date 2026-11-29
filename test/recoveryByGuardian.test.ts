import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import {
    CandidePaymaster,
    EXECUTE_RECOVERY_PRIMARY_TYPE,
    RecoveryRequest,
    SafeAccountV0_3_0,
    SocialRecoveryModule,
    SocialRecoveryModuleGracePeriodSelector,
} from "abstractionkit";
import { RecoveryByGuardianRequest, RecoveryByGuardian } from "../src/recoveryByGuardian";
import { isAccountNotDeployedError } from "../src/errors";
import { TypedDataDomain } from 'viem';
require('dotenv').config()

jest.setTimeout(300000);

const chainId = BigInt(process.env.CHAIN_ID as string)
const serviceUrl =process.env.RECOVERY_SERVICE_URL as string
const bundlerUrl = process.env.BUNDLER_URL as string
const nodeUrl = process.env.NODE_URL as string
const paymasterUrl = process.env.PAYMASTER_URL as string;
const recoveryByGuardian = new RecoveryByGuardian(
    serviceUrl,
    chainId,
    SocialRecoveryModuleGracePeriodSelector.After3Minutes
);

const ownerPrivateKey = generatePrivateKey();
const ownerAccount =  privateKeyToAccount(ownerPrivateKey)
const ownerPublicAddress =  ownerAccount.address;

const newOwnerPrivateKey = generatePrivateKey();
const newOwner =  privateKeyToAccount(newOwnerPrivateKey);
const newOwnerPublicAddress = newOwner.address; 

const firstGuardianPrivateKey = generatePrivateKey();
const firstGuardianAccount =  privateKeyToAccount(firstGuardianPrivateKey);
const firstGuardianPublicAddress =  firstGuardianAccount.address;

const secondGuardianPrivateKey = generatePrivateKey();
const secondGuardianAccount =  privateKeyToAccount(secondGuardianPrivateKey);
const secondGuardianPublicAddress =  secondGuardianAccount.address;

let smartAccount = SafeAccountV0_3_0.initializeNewAccount(
    [ownerPublicAddress],
)
const srm = new SocialRecoveryModule(recoveryByGuardian.recoveryModuleAddress)

beforeAll(async() => {
    const transction1 = srm.createEnableModuleMetaTransaction(
        smartAccount.accountAddress
    );

    const transction2 = srm.createAddGuardianWithThresholdMetaTransaction(
        firstGuardianPublicAddress,
        1n //threshold
    );

    const transction3 = srm.createAddGuardianWithThresholdMetaTransaction(
        secondGuardianPublicAddress,
        2n //threshold
    );

    let userOperation = await smartAccount.createUserOperation(
        [transction1, transction2, transction3],
        nodeUrl,
        bundlerUrl,
    )

    const paymaster = new CandidePaymaster(paymasterUrl)

    let { userOperation: paymasterUserOperation } = await paymaster.createSponsorPaymasterUserOperation(
        smartAccount, userOperation, bundlerUrl)
    userOperation = paymasterUserOperation;

    userOperation.signature = smartAccount.signUserOperation(
        userOperation,
        [ownerPrivateKey],
        chainId,
    )

    const sendUserOperationResponse = await smartAccount.sendUserOperation(
        userOperation, bundlerUrl
    )

    console.log("Useroperation sent. Waiting to be included ......")
    const userOperationReceiptResult = await sendUserOperationResponse.included()
    if (!userOperationReceiptResult || !userOperationReceiptResult.success) {
        throw new Error("Setup UserOperation was not included on-chain")
    }

    console.log("Useroperation receipt received.")
});

describe('RecoveryByGuardian', () => {
    describe('createRecoveryRequest', () => {
        it('should fail if account is not deployed', async () => {
            // an address with no code is answered with details.reason "account-not-deployed"
            const error = await recoveryByGuardian.createRecoveryRequest(
                "0x0000000000000000000000000000000000000000",
                [newOwnerPublicAddress],
                1,
                firstGuardianPublicAddress,
                "0xff"
            ).catch((e) => e);
            expect(error.message).toContain('is not deployed on this network');
            expect(isAccountNotDeployedError(error)).toBe(true);
        });

        it('should fail if wrong signature', async () => {
            await expect(recoveryByGuardian.createRecoveryRequest(
                smartAccount.accountAddress,
                [newOwnerPublicAddress],
                1,
                firstGuardianPublicAddress,
                "0xff"
            )).rejects.toThrow('Invalid signature');
        });

        it('should succeed if correct signature', async () => {
            const recoveryRequestEip712Data = await srm.getRecoveryRequestEip712Data(
                nodeUrl,
                chainId,
                smartAccount.accountAddress,
                [newOwnerPublicAddress],
                1n,
            )

            const guardianSignature = await firstGuardianAccount.signTypedData({
                primaryType: EXECUTE_RECOVERY_PRIMARY_TYPE,
                domain: recoveryRequestEip712Data.domain as TypedDataDomain,
                types: recoveryRequestEip712Data.types,
                message: recoveryRequestEip712Data.messageValue
            })
            // should succeed
            const recoveryRequest = await recoveryByGuardian.createRecoveryRequest(
                smartAccount.accountAddress,
                [newOwnerPublicAddress],
                1,
                firstGuardianPublicAddress,
                guardianSignature
            )

            expect(recoveryRequest.account).toBe(
                smartAccount.accountAddress.toLowerCase()
            );
            expect(recoveryRequest.chainId).toBe(Number(chainId));
            expect(recoveryRequest.newOwners).toStrictEqual(
                [newOwner.address.toLowerCase()]
            );
            expect(recoveryRequest.newThreshold).toBe(1);
            expect(recoveryRequest.nonce).toBe(0n);
            expect(recoveryRequest.signatures).toStrictEqual(
                [[firstGuardianPublicAddress, guardianSignature]]
            );
            expect(recoveryRequest.status).toBe("PENDING");
        });
    });

    describe('getRecoveryRequests', () => {
        it('should return an empty array if account is not a safe', async () => {
            const recoveryRequests =
                await recoveryByGuardian.getRecoveryRequests(
                    "0x0000000000000000000000000000000000000000",
                    0n
                );
            expect(recoveryRequests.length).toBe(0);
        });

        it('should succedd and return a single recovery request', async () => {
            const recoveryRequests =
                await recoveryByGuardian.getRecoveryRequests(
                    smartAccount.accountAddress,
                    0n
                ); 
            expect(recoveryRequests.length).toBe(1);
        });
    });

    describe('executeRecoveryRequest', () => {
       it('should fail if less than threshold signatures submitted', async () => {
            let pendingRecoveryRequests =
                await recoveryByGuardian.getPendingRecoveryRequestsForLatestNonce(
                    nodeUrl,
                    smartAccount.accountAddress,
                );
            expect(pendingRecoveryRequests.length).toBe(1);
            const recoveryId = pendingRecoveryRequests[0].id;

            await expect(
                recoveryByGuardian.executeRecoveryRequest(recoveryId)
            ).rejects.toThrow('This recovery request has insufficient signatures');
        });

        it('should succeed to execute recovery with suffeciant signatures', async () => {
            let executedRecoveryRequest = 
                await recoveryByGuardian.getExecutedRecoveryRequestForLatestNonce(
                    nodeUrl,
                    smartAccount.accountAddress,
                )
            expect(executedRecoveryRequest).toBe(null);

            let pendingRecoveryRequests =
                await recoveryByGuardian.getPendingRecoveryRequestsForLatestNonce(
                    nodeUrl,
                    smartAccount.accountAddress,
                );
            expect(pendingRecoveryRequests.length).toBe(1);
            const recoveryId = pendingRecoveryRequests[0].id;

            const recoveryRequestEip712Data = await srm.getRecoveryRequestEip712Data(
                nodeUrl,
                chainId,
                smartAccount.accountAddress,
                [newOwnerPublicAddress],
                1n,
            )
            const secondGuardianSignature = await secondGuardianAccount.signTypedData({
                primaryType: EXECUTE_RECOVERY_PRIMARY_TYPE,
                domain: recoveryRequestEip712Data.domain as TypedDataDomain,
                types: recoveryRequestEip712Data.types,
                message: recoveryRequestEip712Data.messageValue
            })

            //only needed if multiple signatures are needed
            expect(await recoveryByGuardian.submitGuardianSignatureForRecoveryRequest(
                recoveryId, secondGuardianPublicAddress, secondGuardianSignature
            )).toBe(true);

            expect(await recoveryByGuardian.executeRecoveryRequest(
                recoveryId
            )).toBe(true);

            console.log("start waiting for executing the recovery");
            await new Promise(resolve => setTimeout(resolve, 1*40*1000)); //30 seconds
            console.log("stop waiting for executing the recovery");

            executedRecoveryRequest = 
                await recoveryByGuardian.getExecutedRecoveryRequestForLatestNonce(
                    nodeUrl,
                    smartAccount.accountAddress,
                ) as RecoveryByGuardianRequest;
            expect(executedRecoveryRequest.id).toBe(recoveryId);
            expect(executedRecoveryRequest.status).toBe("EXECUTED");

            pendingRecoveryRequests =
                await recoveryByGuardian.getPendingRecoveryRequestsForLatestNonce(
                    nodeUrl,
                    smartAccount.accountAddress,
                );

            expect(pendingRecoveryRequests.length).toBe(0);
        });
    });

    describe('finalizeRecoveryRequest', () => {
       it('should fail if before grace period', async () => {
            const executedRecoveryRequest = 
                await recoveryByGuardian.getExecutedRecoveryRequestForLatestNonce(
                    nodeUrl,
                    smartAccount.accountAddress,
                ) as RecoveryByGuardianRequest;

            const recoveryId = executedRecoveryRequest.id;

            await expect(
                recoveryByGuardian.finalizeRecoveryRequest(recoveryId)
            ).rejects.toThrow('Recovery request is not yet ready for finalization');
        });

        it('should succeed to finalize recovery after grace period', async () => {
            console.log("start waiting for recovery grace period");
            await new Promise(resolve => setTimeout(resolve, 3*60*1000)); //3 minutes
            console.log("stop waiting for recovery grace period");

            let executedRecoveryRequest = 
                await recoveryByGuardian.getExecutedRecoveryRequestForLatestNonce(
                    nodeUrl,
                    smartAccount.accountAddress,
                ) as RecoveryByGuardianRequest;

            const recoveryId = executedRecoveryRequest.id;
            expect(await recoveryByGuardian.finalizeRecoveryRequest(
                recoveryId
            )).toBe(true);

            console.log("start waiting for executing the finalization transaction");
            await new Promise(resolve => setTimeout(resolve, 1*60*1000)); //1 minute
            console.log("stop waiting for executing the finalization transaction");
            

            executedRecoveryRequest = 
                await recoveryByGuardian.getExecutedRecoveryRequestForLatestNonce(
                    nodeUrl,
                    smartAccount.accountAddress,
                ) as RecoveryByGuardianRequest;
            expect(executedRecoveryRequest).toBe(null);

            const finalizedRecoveryRequest = 
                await recoveryByGuardian.getFinalizedRecoveryRequestForLatestNonce(
                    nodeUrl,
                    smartAccount.accountAddress,
                ) as RecoveryByGuardianRequest;
            expect(finalizedRecoveryRequest.status).toBe("FINALIZED");
        });
    });
});
